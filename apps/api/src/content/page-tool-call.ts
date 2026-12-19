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
  /** The connected apps the viewer may use in their own Space. */
  context: (viewer: Viewer) => Promise<Pick<AdapterContext, "connectedConnections">>;
  /** The viewer's own approval rules. */
  rules: (viewer: Viewer) => Promise<ActionApprovalRule[]>;
};

/** Why a page's tool did not run or did not finish; a code only, nothing the tool said. */
export class PageToolRefused extends Error {
  constructor(readonly code: PageSourceError) {
    super(code);
    this.name = "PageToolRefused";
  }
}

/** The viewer's connector tool a page's call resolves to, before anything is sent. */
export type ResolvedPageTool = {
  /** The tool as the viewer's connector names it, and the accounts it would use. */
  label: string;
  accounts: string[];
  /** Names the tool and every credential the call could run with, so a changed one needs a new preview. */
  identity: string;
  execute: () => Promise<unknown>;
};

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
  options: { write: boolean; timeoutMs: number },
): Promise<unknown> {
  return (await resolvePageTool(deps, viewer, page, args, options)).execute();
}

/**
 * Finds and checks the viewer's tool for a page call, with their rules, and returns it ready to
 * run. Nothing is sent until `execute`. `executionId` names the call to the provider, so one
 * confirmed run keeps one identity across attempts.
 */
export async function resolvePageTool(
  deps: PageToolDeps,
  viewer: Viewer,
  page: { pageId: string; what: string; tool: string },
  args: Record<string, unknown>,
  options: { write: boolean; timeoutMs: number; executionId?: string },
): Promise<ResolvedPageTool> {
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
  const rules = await deps.rules(viewer);
  const readOnly = declaredRead(resolved.tool);
  const refused = options.write
    ? resolveActionApprovalDetail({
        toolName: approval.name,
        toolAliases: approval.aliases,
        connectorKind,
        readOnly,
        rules,
      }).decision === "deny"
    : watchToolRefusal({
        toolName: approval.name,
        toolAliases: approval.aliases,
        connectorKind,
        readOnly,
        rules,
      });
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
