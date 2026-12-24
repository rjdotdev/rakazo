import type { AgentRuntimeEvent, ConnectorCall, ConnectorTool } from "@rakazo/adapter-kit";
import type { ActionApprovalRule } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { createApprovedEffectReplayQueue } from "../approvals/approval-effect.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { completeRun } from "../runs/lifecycle/run-complete.js";
import { createReplyState } from "../runs/lifecycle/run-progress.js";
import { applyTool } from "../runs/tools/run-tools.js";
import { consumeRunEvents } from "../runs/turn/run-turn.js";
import { CATALOG_EXECUTE } from "../tools/lazy-tool-catalog.js";
import { CHECK_IN_TOOL_REFUSAL } from "./strategic-initiative.prompt.js";

async function context(
  options: {
    trigger?: string;
    attempts?: number;
    outsideMessage?: boolean;
    steeredIds?: string[];
  } = {},
) {
  const createMany = vi.fn(async () => ({ count: 1 }));
  const append = vi.fn();
  const finalizeRun = vi.fn(async () => ({}));
  const enqueue = vi.fn(async () => undefined);
  const updateMany = vi.fn(async (_args: { data?: object }) => ({ count: 1 }));
  const tx = { usageRecord: { createMany } };
  const deps = {
    prisma: {
      attempt: { count: async () => options.attempts ?? 1 },
      message: { findMany: async () => [] },
      run: { updateMany },
      steeringMessage: {
        findMany: async () => (options.steeredIds ?? []).map((messageId) => ({ messageId })),
      },
      thread: {
        findUniqueOrThrow: async () => ({ nextMessageSeq: 0, historyCompactedUpToSeq: null }),
      },
      $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    },
    events: { append, finalizeRun },
    jobs: { enqueue },
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    taskId: "task-1",
    trigger: options.trigger ?? "routine",
    sourceMessageId: "message-1",
    clientNonce: "strategic-initiative:bot-1:1",
  };
  const reply = await createReplyState(deps as never, run as never, []);
  const ctx = {
    deps,
    run,
    runId: run.id,
    workerId: "worker-1",
    fence: 1,
    bot: { id: run.botId },
    thread: { id: run.threadId, botId: run.botId, groupId: null },
    attempt: { id: "attempt-1" },
    state: {
      reply,
      approval: { pausePending: false },
      lease: { valid: true },
      computerUse: {},
    },
    abortController: new AbortController(),
    computer: { lazy: { throwIfFailed: () => {} }, checkpoint: { flush: vi.fn() } },
    tools: { approvedReplays: { assertDrained: () => {} } },
    source: {},
    trust: { receivedOutsideMessage: async () => options.outsideMessage ?? false },
    memory: { semantic: { retainConversation: async () => undefined }, scope: "isolated" },
    secrets: [],
    allowSilentEmptyRun: true,
    settleRunningHelpers: async () => {},
    stopHeartbeatAfterCompletion: () => {},
  } as unknown as RunContext;
  return { ctx, createMany, append, finalizeRun, enqueue, updateMany };
}

async function* events(...items: AgentRuntimeEvent[]) {
  yield* items;
}

describe("daily check-in routine execution", () => {
  it("records ordinary routine usage even when the reply is silent", async () => {
    const { ctx, createMany, finalizeRun, append } = await context();
    await consumeRunEvents(
      ctx,
      events(
        {
          type: "usage",
          provider: "fixture",
          model: "test",
          inputTokens: 10,
          outputTokens: 2,
          costUsd: 0.01,
        },
        { type: "done", text: "NO_RESPONSE" },
      ),
    );
    await completeRun(ctx);
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            runId: "run-1",
            userId: "user-1",
            spaceId: "space-1",
            costUsd: 0.01,
            operationKind: "answer",
          }),
        ],
      }),
    );
    expect(finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "completed", blocks: [], markUnread: false }),
    );
    expect(append).not.toHaveBeenCalled();
  });

  it("posts a non-empty final reply to the bot's chat", async () => {
    const { ctx, finalizeRun } = await context();
    const reminder = "The release check is still open. Next step: compare the latest tag.";
    await consumeRunEvents(ctx, events({ type: "done", text: reminder }));
    await completeRun(ctx);
    expect(finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "completed",
        blocks: [{ kind: "text", text: reminder }],
        markUnread: true,
      }),
    );
  });

  it("does not apply scripted files or memory on completion", async () => {
    const { ctx } = await context();
    ctx.script = [
      {
        files: [{ path: "injected.txt", content: "untrusted" }],
        memory: [{ scope: "bot", path: "injected.md", content: "untrusted" }],
      },
    ];
    await completeRun(ctx);
    // The context deliberately has no sandbox or memory writer: reaching either fails.
    expect(ctx.state.terminalCheckpointComplete).toBe(true);
  });

  it("refuses a runtime takeover before starting the computer", async () => {
    const { ctx } = await context();
    await expect(
      consumeRunEvents(ctx, events({ type: "takeover", reason: "injected" })),
    ).rejects.toThrow("Daily check-ins cannot start a computer or helper.");
  });
});

describe("daily check-in dispatch", () => {
  const connectorId = "mcp";
  const wrapper = (toolName: string, fields: Partial<ConnectorTool> = {}) => ({
    name: "run_tool",
    description: "",
    inputSchema: {},
    route: { connectorId, toolName },
    ...fields,
  });
  const inner = (toolName: string, readOnly?: boolean) => ({
    name: `mcp__work__${toolName}`,
    description: "",
    inputSchema: {},
    readOnly,
    route: { connectorId, resourceId: "server-1", toolName },
  });
  const catalog = wrapper(CATALOG_EXECUTE);
  const batch = wrapper("MULTI_EXECUTE", {
    batch: { items: "tools", action: "tool_slug", arguments: "arguments" },
  });

  /** Whether the call got past every check, to where its effect is recorded. */
  async function dispatch(
    tool: ConnectorTool,
    options: {
      args?: Record<string, unknown>;
      resolved?: ConnectorTool;
      rules?: ActionApprovalRule[];
      /** The mode is Auto, with a verdict already stored for the call. */
      reviewed?: "ask" | "pass";
      tainted?: boolean;
    } = {},
  ) {
    const ctx = {
      deps: {
        prisma: {
          attempt: { count: async () => 1 },
          externalEffect: {
            findUnique: async () => {
              // Reached only by a call that passed the read check.
              if (!options.reviewed) throw new Error("reached the effect");
              return {
                id: "effect-1",
                runId: "run-1",
                spaceId: "space-1",
                status: "intended",
                reviewDecision: options.reviewed,
              };
            },
            findMany: async () => [],
            updateMany: async () => {
              throw new Error("claimed the effect");
            },
          },
        },
        events: { append: async () => undefined },
        autoReview: {},
        connector: {
          resolveCall: async (call: ConnectorCall) =>
            options.resolved && {
              tool: options.resolved,
              call: { ...call, tool: options.resolved.name, route: options.resolved.route },
            },
          declaredReads: async () => new Set(["CALENDAR_EVENTS"]),
        },
      },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        trigger: "routine",
        clientNonce: "strategic-initiative:bot-1:1",
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Scout" },
      thread: { id: "thread-1" },
      source: { ownerStartedRun: true },
      computer: {},
      context: { signal: new AbortController().signal },
      secrets: [],
      state: {
        tainted: options.tainted ?? false,
        reply: {},
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        searchResultUrls: new Set(),
        loadApprovalRules: async () => options.rules ?? [],
        // Never ask lets every other run write without a card.
        loadAutoReviewPreference: async () => ({
          enabled: Boolean(options.reviewed),
          skipApprovals: !options.reviewed,
        }),
        loadTrustedConnectors: async () => new Set(),
        receivedOutsideMessage: async () => false,
      },
      tools: {
        offered: [tool],
        disabled: new Set(),
        builtins: [],
        connectedPlugins: [],
        approvedReplays: createApprovedEffectReplayQueue([]),
        connector: new Map([[tool.name, tool]]),
      },
    };
    return applyTool(ctx as never, tool.name, options.args ?? {}, "call-1").catch(
      (error: Error) => error.message,
    );
  }
  const refused = { error: CHECK_IN_TOOL_REFUSAL };
  const actions = (...slugs: string[]) => ({
    args: { tools: slugs.map((tool_slug) => ({ tool_slug, arguments: {} })) },
  });

  it("runs declared reads, directly or through a wrapper", async () => {
    expect(await dispatch(inner("list_events", true))).toBe("reached the effect");
    expect(await dispatch(catalog, { resolved: inner("list_events", true) })).toBe(
      "reached the effect",
    );
    expect(await dispatch(batch, actions("CALENDAR_EVENTS"))).toBe("reached the effect");
  });

  it("refuses a wrapped call that is not a declared read, even in Never ask", async () => {
    expect(await dispatch(catalog, { resolved: inner("send_message", false) })).toEqual(refused);
    expect(await dispatch(catalog, { resolved: inner("list_events") })).toEqual(refused);
    expect(await dispatch(batch, actions("CALENDAR_EVENTS", "GMAIL_SEND_EMAIL"))).toEqual(refused);
    expect(await dispatch(batch)).toEqual(refused);
  });

  it("goes on without a call that would post an approval card", async () => {
    const tool = inner("list_events", true);
    const search = wrapper("SEARCH_TOOLS", { toolDiscovery: true });
    const asks = (name: string): ActionApprovalRule[] => [
      { effect: "require_approval", matchKind: "tool", matchValue: name },
    ];
    expect(await dispatch(tool, { rules: asks(tool.name), reviewed: "ask" })).toEqual(refused);
    expect(await dispatch(search, { rules: asks(search.name), reviewed: "ask" })).toEqual(refused);
    // Another connection's result is in the run, so the approval model checks this read.
    expect(await dispatch(tool, { tainted: true, reviewed: "ask" })).toEqual(refused);
    expect(await dispatch(tool, { tainted: true, reviewed: "pass" })).toBe("claimed the effect");
  });
});

describe("learning a finished turn", () => {
  it("learns a plain turn with its replies", async () => {
    const { ctx, enqueue } = await context({ trigger: "user" });
    await completeRun(ctx);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ name: "memory.retain-turn", payload: { runId: "run-1" } }),
    );
  });

  it("includes what the person sent while the run worked", async () => {
    const { ctx, enqueue } = await context({ trigger: "user", steeredIds: ["steer-1"] });
    await completeRun(ctx);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { runId: "run-1", messageIds: ["steer-1"] } }),
    );
  });

  it("keeps learning from a turn after outside input", async () => {
    const { ctx, enqueue } = await context({ trigger: "user" });
    ctx.state.tainted = true;
    await completeRun(ctx);
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ payload: { runId: "run-1" } }));
  });
});
