import type {
  AdapterContext,
  ConnectorCall,
  ConnectorProvider,
  ConnectorTool,
} from "@rakazo/adapter-kit";
import type { PageSourceError } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import {
  batchActions,
  connectorKindFromToolName,
  connectorToolApprovalIdentity,
  deadlineSignal,
  resolveActionApprovalForTools,
  watchToolRefusal,
  withAbort,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { listApprovalRules } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { connectedContextFor } from "../integrations/connection-context.js";
import { declaredRead } from "../routines/routine-watch.js";

type Viewer = { userId: string; spaceId: string };

export type PageToolDeps = {
  connector: Pick<ConnectorProvider, "discoverTools" | "execute" | "resolveCall">;
  /** The connected apps the viewer may use in their own Space. */
  context: (viewer: Viewer) => Promise<Pick<AdapterContext, "connectedConnections">>;
  /** The viewer's own approval rules. */
  rules: (viewer: Viewer) => Promise<ActionApprovalRule[]>;
};

export function pageToolDeps(deps: {
  prisma: PrismaClient;
  connectors: PageToolDeps["connector"];
}): PageToolDeps {
  return {
    connector: deps.connectors,
    context: (viewer) => connectedContextFor(deps.prisma, viewer),
    rules: async (viewer) => (await listApprovalRules(deps.prisma, viewer)) as ActionApprovalRule[],
  };
}

export class PageToolRefused extends Error {
  constructor(readonly code: PageSourceError) {
    super(code);
    this.name = "PageToolRefused";
  }
}

/**
 * Runs one connector tool a page declares, as the viewer: with their connected apps and their
 * approval rules, never the page owner's. A read takes only tools declared read-only. A write
 * takes any tool the viewer's rules do not block; the viewer's confirmation, asked by the host
 * before this runs, stands in for the approval the rules would otherwise ask for.
 */
export async function runPageTool(
  deps: PageToolDeps,
  viewer: Viewer,
  page: { pageId: string; what: string; tool: string },
  args: Record<string, unknown>,
  options: {
    write: boolean;
    timeoutMs: number;
    operationId?: string;
    beforeExecute?: () => Promise<void>;
  },
): Promise<unknown> {
  const operationId = options.operationId ?? `page-source:${page.pageId}:${crypto.randomUUID()}`;
  const signal = deadlineSignal(options.timeoutMs);
  const connected = await deps.context(viewer);
  if (!connected.connectedConnections?.length) throw new PageToolRefused("not_connected");
  const ctx: AdapterContext = {
    operationId,
    traceId: operationId,
    spaceId: viewer.spaceId,
    userId: viewer.userId,
    signal,
    ...connected,
  };
  let tools: ConnectorTool[];
  try {
    tools = await withAbort(deps.connector.discoverTools(ctx), signal);
  } catch {
    throw new PageToolRefused("failed");
  }
  const call: ConnectorCall = { tool: page.tool, args, executionId: operationId };
  const tool = tools.find((candidate) => candidate.name === page.tool);
  let resolved: { call: ConnectorCall; tool: ConnectorTool } | undefined = tool
    ? { call: { ...call, route: tool.route }, tool }
    : undefined;
  if (!resolved) {
    try {
      resolved = await withAbort(Promise.resolve(deps.connector.resolveCall?.(call, ctx)), signal);
    } catch (error) {
      getLogger().warn("page tool lookup failed", {
        "page.id": page.pageId,
        "page.tool": page.what,
        reason: error instanceof Error ? error.name : "unknown",
      });
      throw new PageToolRefused("failed");
    }
  }
  if (!resolved) throw new PageToolRefused("not_connected");
  const approval = connectorToolApprovalIdentity(
    resolved.tool.name,
    resolved.tool.route,
    resolved.tool.previousName,
  );
  const providers = connected.connectedConnections.map((row) => row.externalId);
  const connectorKind = connectorKindFromToolName(approval.name, providers);
  const rules = await deps.rules(viewer);
  const readOnly = declaredRead(resolved.tool);
  const execution = { ...resolved.call, executionId: operationId };
  if (options.write) {
    const shape = resolved.tool.batch;
    const batch = shape && batchActions(shape, execution.args);
    if (batch && !batch.complete) throw new PageToolRefused("forbidden");
    const scope = shape?.approvalScope;
    const wrapper = { ...approval, connectorKind };
    const policy = resolveActionApprovalForTools({
      tools: batch
        ? batch.actions.map((name) => ({
            name,
            connectorKind: connectorKindFromToolName(name, providers),
            connectionId: scope?.connectionId,
            connectionRevision: scope?.connectionRevision,
            readOnly:
              scope || resolved.tool.readOnly === false
                ? false
                : tools.find((tool) => tool.name === name)?.readOnly,
          }))
        : [{ ...wrapper, readOnly }],
      wrapper: batch ? wrapper : undefined,
      rules,
    });
    if (policy.decision === "deny") throw new PageToolRefused("forbidden");
    if (scope && batch) {
      execution.approvalBinding = await withAbort(scope.resolve(batch.actions, signal), signal);
      if (!execution.approvalBinding) throw new PageToolRefused("forbidden");
    }
  } else if (
    watchToolRefusal({
      toolName: approval.name,
      toolAliases: approval.aliases,
      connectorKind,
      readOnly,
      rules,
    })
  )
    throw new PageToolRefused("forbidden");
  signal.throwIfAborted();
  await options.beforeExecute?.();
  let data: unknown;
  let failed = false;
  let received = false;
  try {
    await withAbort(
      (async () => {
        for await (const event of deps.connector.execute(execution, ctx)) {
          if (event.type === "result") {
            received = true;
            data = event.data;
          } else if (event.type === "error") failed = true;
        }
      })(),
      signal,
    );
  } catch (error) {
    getLogger().warn("page tool failed", {
      "page.id": page.pageId,
      "page.tool": page.what,
      reason: error instanceof Error ? error.name : "unknown",
    });
    throw new PageToolRefused("failed");
  }
  if (data && typeof data === "object") {
    const result = data as { isError?: boolean; error?: unknown };
    if (result.isError === true || result.error != null) failed = true;
  }
  if (failed || (options.write && !received)) throw new PageToolRefused("failed");
  return data;
}
