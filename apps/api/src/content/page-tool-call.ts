import type {
  AdapterContext,
  ConnectorCall,
  ConnectorProvider,
  ConnectorTool,
} from "@rakazo/adapter-kit";
import { declaredRead, stableStringify } from "@rakazo/adapters";
import type { PageSourceError } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import {
  connectorKindFromToolName,
  connectorToolApprovalIdentity,
  deadlineSignal,
  humanizeToolName,
  resolveActionApprovalDetail,
  watchToolRefusal,
  withAbort,
} from "@rakazo/core";
import { getLogger } from "@rakazo/logging";

type Viewer = { userId: string; spaceId: string };

export type PageToolDeps = {
  connector: Pick<ConnectorProvider, "discoverTools" | "execute" | "resolveCall">;
  context: (viewer: Viewer) => Promise<Pick<AdapterContext, "connectedConnections">>;
  rules: (viewer: Viewer) => Promise<ActionApprovalRule[]>;
};

export class PageToolRefused extends Error {
  constructor(readonly code: PageSourceError) {
    super(code);
    this.name = "PageToolRefused";
  }
}

export async function resolvePageTool(
  deps: PageToolDeps,
  viewer: Viewer,
  page: { pageId: string; what: string; tool: string },
  args: Record<string, unknown>,
  options: { write: boolean; timeoutMs: number; executionId?: string },
) {
  const operationId =
    options.executionId ??
    `${options.write ? "page-action" : "page-source"}:${page.pageId}:${Date.now()}`;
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
  const connectorKind = connectorKindFromToolName(
    approval.name,
    ctx.connectedConnections?.map((row) => row.externalId),
  );
  const policy = {
    toolName: approval.name,
    toolAliases: approval.aliases,
    connectorKind,
    readOnly: declaredRead(resolved.tool),
    rules: await deps.rules(viewer),
  };
  const refused = options.write
    ? resolveActionApprovalDetail(policy).decision === "deny"
    : watchToolRefusal(policy);
  if (refused) throw new PageToolRefused("forbidden");
  const run = resolved;
  const { route } = run.tool;
  const accounts = (ctx.connectedConnections ?? []).filter(
    (row) =>
      row.externalId.toLowerCase() === connectorKind &&
      (!route?.connectionId || row.id === route.connectionId),
  );
  return {
    label: run.tool.label ?? humanizeToolName(approval.name),
    accounts: accounts.map((row) => row.displayName),
    identity: stableStringify([
      approval.name,
      route ?? null,
      (ctx.connectedConnections ?? [])
        .map((row) => [
          row.id,
          row.connectorId,
          row.displayName,
          row.providerRef,
          row.organizationId,
        ])
        .sort(),
    ]),
    execute: async () => {
      let data: unknown;
      let failed = false;
      try {
        await withAbort(
          (async () => {
            for await (const event of deps.connector.execute(run.call, ctx)) {
              if (event.type === "result") data = event.data;
              else if (event.type === "error") failed = true;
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
      if (failed) throw new PageToolRefused("failed");
      return data;
    },
  };
}
