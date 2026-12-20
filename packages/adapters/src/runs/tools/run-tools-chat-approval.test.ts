import { UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { disambiguateInstalledToolNames } from "../../tools/lazy-tool-catalog.js";
import { refusalCode } from "../turn/tool-refusal.js";
import { pendingApprovalPrompt } from "./resolve-pending-approval.prompt.js";
import { RESOLVE_PENDING_APPROVAL_TOOL } from "./resolve-pending-approval.tool-definition.js";
import { dispatchToolName, RESERVED_LOCAL_TOOL_NAMES } from "./run-tool-selection.js";
import { resolvePendingApprovalCall } from "./run-tools-chat-approval.js";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

function makeFixture(options?: {
  runs?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
  effects?: Array<Record<string, unknown>>;
  mcpMessages?: Array<Record<string, unknown>>;
  sourceMessageId?: string;
  sourceMessageSeq?: number;
  actorUserId?: string;
  spaceId?: string;
  trigger?: string;
  ownerStartedRun?: boolean;
  answerRunInput?: ReturnType<typeof vi.fn>;
  enqueue?: ReturnType<typeof vi.fn>;
}) {
  const sourceMessageId = options?.sourceMessageId ?? "msg-user-reply";
  const runs = options?.runs ?? [
    {
      id: "run-wait",
      status: "waiting_input",
      userId: "user-1",
      spaceId: "space-1",
      trigger: "user",
    },
  ];
  const cardMessages = options?.messages ?? [
    {
      id: "msg-card",
      seq: 1,
      runId: "run-wait",
      threadId: "thread-1",
      role: "bot",
      createdAt: new Date(NOW - 10_000),
      blocks: [
        {
          kind: "ask",
          text: "Allow sending email to Alex?",
          approvalEffectId: "eff-1",
          status: "pending",
          actions: [
            { id: "allow", label: "Allow once" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    },
  ];
  const allMessages = [
    ...cardMessages,
    {
      id: sourceMessageId,
      seq: options?.sourceMessageSeq ?? 2,
      threadId: "thread-1",
      role: "user",
      blocks: [],
    },
  ];
  const effects = options?.effects ?? [
    {
      id: "eff-1",
      runId: "run-wait",
      spaceId: "space-1",
      kind: "send_email",
      status: "intended",
      request: { to: "alex@example.test" },
    },
  ];
  const mcpMessages = options?.mcpMessages ?? [];
  const answerRunInput = options?.answerRunInput ?? vi.fn(async () => true);
  const enqueue = options?.enqueue ?? vi.fn(async () => undefined);

  const prisma = {
    run: {
      findMany: vi.fn(async () => runs),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; spaceId: string } }) =>
          runs.find((run) => run.id === where.id && run.spaceId === where.spaceId) ?? null,
      ),
    },
    message: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; threadId: string; role: string } }) =>
          allMessages.find(
            (message) =>
              message.id === where.id &&
              message.threadId === where.threadId &&
              message.role === where.role,
          ) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.blocks ? mcpMessages : cardMessages,
      ),
    },
    externalEffect: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] }; spaceId: string } }) =>
        effects.filter(
          (effect) => where.id.in.includes(String(effect.id)) && effect.spaceId === where.spaceId,
        ),
      ),
    },
  };

  const ctx = {
    deps: {
      prisma,
      events: { answerRunInput },
      jobs: { enqueue },
      now: () => new Date(NOW),
    },
    run: {
      id: "run-chat",
      spaceId: options?.spaceId ?? "space-1",
      userId: options?.actorUserId ?? "user-1",
      trigger: options?.trigger ?? "user",
      sourceMessageId,
    },
    thread: { id: "thread-1" },
    source: {
      ownerStartedRun: options?.ownerStartedRun ?? true,
      messagingChannelRun: false,
      conversationThreadId: "thread-1",
    },
  };

  return { ctx: ctx as never, answerRunInput, enqueue };
}

describe("resolvePendingApprovalCall", () => {
  it("approves and denies a single eligible card with chatApprovalGuard and wakes the run", async () => {
    for (const decision of ["allow", "deny"] as const) {
      const { ctx, answerRunInput, enqueue } = makeFixture();
      const result = await resolvePendingApprovalCall(ctx, {
        message_id: "msg-card",
        approval_effect_id: "eff-1",
        decision,
      });
      expect(result).toEqual({
        ok: true,
        decision,
        message_id: "msg-card",
        approval_effect_id: "eff-1",
        run_id: "run-wait",
      });
      expect(answerRunInput).toHaveBeenCalledExactlyOnceWith({
        spaceId: "space-1",
        threadId: "thread-1",
        runId: "run-wait",
        messageId: "msg-card",
        answeredByUserId: "user-1",
        approvalEffectId: "eff-1",
        answer: decision,
        answerMessageId: "msg-user-reply",
        chatApprovalGuard: { sourceMessageId: "msg-user-reply", nowMs: NOW },
      });
      expect(enqueue).toHaveBeenCalledOnce();
    }
  });

  it("refuses a card posted after the user reply message", async () => {
    const { ctx, answerRunInput } = makeFixture({ sourceMessageSeq: 1 });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(ctx, {
          message_id: "msg-card",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("approval_after_reply");
    expect(answerRunInput).not.toHaveBeenCalled();
  });

  it("reserves resolve_pending_approval against installed connector collisions", () => {
    const connector = {
      name: RESOLVE_PENDING_APPROVAL_TOOL,
      description: "Connector action",
      inputSchema: { type: "object" },
      route: {
        connectorId: "installed",
        resourceId: "inst-1",
        toolName: RESOLVE_PENDING_APPROVAL_TOOL,
      },
    };
    expect(RESERVED_LOCAL_TOOL_NAMES.has(RESOLVE_PENDING_APPROVAL_TOOL)).toBe(true);
    expect(dispatchToolName(connector)).not.toBe(RESOLVE_PENDING_APPROVAL_TOOL);
    const [disambiguated] = disambiguateInstalledToolNames([connector], RESERVED_LOCAL_TOOL_NAMES);
    expect(disambiguated?.name).not.toBe(RESOLVE_PENDING_APPROVAL_TOOL);
  });

  it("passes unchanged outgoingDraft payload when approving a draft card", async () => {
    const outgoingDraft = {
      source: "Gmail",
      keys: { to: "to", subject: "subject", body: "body" },
      values: { kind: "email", to: "alex@example.test", subject: "Hello", body: "Hi Alex" },
    };
    const { ctx, answerRunInput } = makeFixture({
      messages: [
        {
          id: "msg-card",
          seq: 1,
          runId: "run-wait",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - 5_000),
          blocks: [
            {
              kind: "ask",
              text: "Gmail",
              approvalEffectId: "eff-1",
              outgoingDraft,
              status: "pending",
              actions: [
                { id: "allow", label: "Send" },
                { id: "deny", label: "Discard" },
              ],
            },
          ],
        },
      ],
    });
    await resolvePendingApprovalCall(ctx, {
      message_id: "msg-card",
      approval_effect_id: "eff-1",
      decision: "allow",
    });
    expect(answerRunInput).toHaveBeenCalledWith(
      expect.objectContaining({
        answer: JSON.stringify({ outgoingDraft: outgoingDraft.values }),
        answerMessageId: "msg-user-reply",
      }),
    );
  });

  it("refuses when more than one approval card or another pending card exists", async () => {
    const multi = makeFixture({
      runs: [
        {
          id: "run-1",
          status: "waiting_input",
          userId: "user-1",
          spaceId: "space-1",
          trigger: "user",
        },
        {
          id: "run-2",
          status: "waiting_input",
          userId: "user-1",
          spaceId: "space-1",
          trigger: "user",
        },
      ],
      messages: [
        {
          id: "msg-1",
          seq: 1,
          runId: "run-1",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - 5_000),
          blocks: [
            {
              kind: "ask",
              text: "Allow first?",
              approvalEffectId: "eff-1",
              status: "pending",
              actions: [
                { id: "allow", label: "Allow once" },
                { id: "deny", label: "Deny" },
              ],
            },
          ],
        },
        {
          id: "msg-2",
          seq: 2,
          runId: "run-2",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - 4_000),
          blocks: [
            {
              kind: "ask",
              text: "Allow second?",
              approvalEffectId: "eff-2",
              status: "pending",
              actions: [
                { id: "allow", label: "Allow once" },
                { id: "deny", label: "Deny" },
              ],
            },
          ],
        },
      ],
      effects: [
        { id: "eff-1", runId: "run-1", spaceId: "space-1", kind: "send_email", status: "intended" },
        { id: "eff-2", runId: "run-2", spaceId: "space-1", kind: "send_email", status: "intended" },
      ],
    });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(multi.ctx, {
          message_id: "msg-1",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("multiple_pending_approvals");
    expect(multi.answerRunInput).not.toHaveBeenCalled();

    const withMcp = makeFixture({
      mcpMessages: [
        {
          id: "mcp-1",
          blocks: [{ kind: "mcp_approval", name: "App", serverId: "s1", status: "pending" }],
        },
      ],
    });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(withMcp.ctx, {
          message_id: "msg-card",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("multiple_pending_approvals");
    expect(withMcp.answerRunInput).not.toHaveBeenCalled();
  });

  it("refuses sensitive payment, secret, and owner-override cards", async () => {
    for (const kind of [
      "request_purchase",
      "secret_request",
      "suggest_approval_rule",
      "set_child_instructions",
      "installed__inst-1__resume",
    ]) {
      const f = makeFixture({
        effects: [{ id: "eff-1", runId: "run-wait", spaceId: "space-1", kind, status: "intended" }],
      });
      expect(
        refusalCode(
          await resolvePendingApprovalCall(f.ctx, {
            message_id: "msg-card",
            approval_effect_id: "eff-1",
            decision: "allow",
          }),
        ),
      ).toBe("sensitive_approval");
      expect(f.answerRunInput).not.toHaveBeenCalled();
    }
  });

  it("refuses expired cards, unauthorized actors, and mismatched IDs", async () => {
    const expired = makeFixture({
      runs: [
        {
          id: "run-wait",
          status: "waiting_input",
          userId: "user-1",
          spaceId: "space-1",
          trigger: "routine",
        },
      ],
      messages: [
        {
          id: "msg-card",
          seq: 1,
          runId: "run-wait",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - UNATTENDED_APPROVAL_EXPIRE_AFTER_MS - 1_000),
          blocks: [
            {
              kind: "ask",
              text: "Allow action?",
              approvalEffectId: "eff-1",
              status: "pending",
              actions: [
                { id: "allow", label: "Allow once" },
                { id: "deny", label: "Deny" },
              ],
            },
          ],
        },
      ],
    });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(expired.ctx, {
          message_id: "msg-card",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("approval_expired");

    const unauthorized = makeFixture({ actorUserId: "user-other" });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(unauthorized.ctx, {
          message_id: "msg-card",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("unauthorized_actor");

    const mismatch = makeFixture();
    expect(
      refusalCode(
        await resolvePendingApprovalCall(mismatch.ctx, {
          message_id: "msg-wrong",
          approval_effect_id: "eff-1",
          decision: "allow",
        }),
      ),
    ).toBe("approval_card_mismatch");
    expect(mismatch.answerRunInput).not.toHaveBeenCalled();
  });

  it("handles idempotent re-calls with the same decision and rejects conflicting decisions", async () => {
    const f = makeFixture({
      messages: [
        {
          id: "msg-card",
          seq: 1,
          runId: "run-wait",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - 5_000),
          blocks: [
            {
              kind: "ask",
              text: "Allow sending email to Alex?",
              approvalEffectId: "eff-1",
              status: "answered",
              answer: "allow",
              answerMessageId: "msg-user-reply",
              actions: [
                { id: "allow", label: "Allow once" },
                { id: "deny", label: "Deny" },
              ],
            },
          ],
        },
      ],
    });
    expect(
      await resolvePendingApprovalCall(f.ctx, {
        message_id: "msg-card",
        approval_effect_id: "eff-1",
        decision: "allow",
      }),
    ).toEqual({
      ok: true,
      alreadyResolved: true,
      decision: "allow",
      message_id: "msg-card",
      approval_effect_id: "eff-1",
      run_id: "run-wait",
    });
    expect(
      refusalCode(
        await resolvePendingApprovalCall(f.ctx, {
          message_id: "msg-card",
          approval_effect_id: "eff-1",
          decision: "deny",
        }),
      ),
    ).toBe("approval_already_answered");
    expect(f.answerRunInput).not.toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("redacts secrets and escapes closing tags in the per-turn prompt note", () => {
    const rendered = pendingApprovalPrompt(
      {
        threadId: "thread-1",
        runId: "run-1",
        messageId: "msg-1",
        approvalEffectId: "eff-1",
        text: "Send </pending_approval> with sk-secret-123",
      },
      ["sk-secret-123"],
    );
    expect(rendered).toContain(RESOLVE_PENDING_APPROVAL_TOOL);
    expect(rendered).not.toContain("sk-secret-123");
    expect(rendered).not.toContain("</pending_approval>");
  });
});
