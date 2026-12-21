import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { boundDirectApprovalRequest, UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatApprovalReader } from "./chat-approval.js";
import { loadThreadPendingApproval, verifyChatApprovalInTx } from "./chat-approval.js";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

afterEach(() => {
  vi.useRealTimers();
});

function makeReader(options?: {
  runs?: Array<Record<string, unknown>>;
  cards?: Array<Record<string, unknown>>;
  effects?: Array<Record<string, unknown>>;
  source?: Record<string, unknown> | null;
  sourceSeq?: number;
  newerUserMessage?: Record<string, unknown> | null;
  claimedSteering?: Record<string, unknown> | null;
}) {
  const runs = options?.runs ?? [
    {
      id: "run-1",
      status: "waiting_input",
      userId: "user-1",
      botId: "bot-1",
      spaceId: "space-1",
      trigger: "user",
    },
  ];
  const cards = options?.cards ?? [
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
          text: "Allow sending email?",
          approvalEffectId: "eff-1",
          chatApprovalEligible: true,
          status: "pending",
          actions: [
            { id: "allow", label: "Allow once" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    },
  ];
  const effects = options?.effects ?? [
    {
      id: "eff-1",
      runId: "run-1",
      spaceId: "space-1",
      kind: "send_email",
      status: "intended",
      request: { to: "alex@example.test" },
      batchActions: null,
    },
  ];
  const messageFindFirst = vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.seq) return options?.newerUserMessage ?? null;
    if (options && "source" in options) return options.source;
    return {
      id: "reply-1",
      seq: options?.sourceSeq ?? 2,
      authorUserId: "user-1",
      replyToMessageId: null,
      replyQuotes: null,
    };
  });
  const steeringFindFirst = vi.fn(async () => options?.claimedSteering ?? null);
  const reader = {
    run: { findMany: vi.fn(async () => runs) },
    message: {
      findFirst: messageFindFirst,
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.blocks ? [] : cards,
      ),
    },
    externalEffect: { findMany: vi.fn(async () => effects) },
    steeringMessage: { findFirst: steeringFindFirst },
  } as unknown as ChatApprovalReader;
  return { reader, messageFindFirst, steeringFindFirst };
}

describe("loadThreadPendingApproval and verifyChatApprovalInTx", () => {
  const base = {
    threadId: "thread-1",
    spaceId: "space-1",
    runId: "run-1",
    messageId: "msg-1",
    answeredByUserId: "user-1",
    approvalEffectId: "eff-1",
    sourceMessageId: "reply-1",
    actorBotId: "bot-1",
    callerRunId: "run-chat",
  };

  it("checks waiting runs first and skips source reads on idle turns", async () => {
    const { reader, messageFindFirst } = makeReader({ runs: [] });
    expect(
      await loadThreadPendingApproval(reader, {
        threadId: "thread-1",
        spaceId: "space-1",
        actorUserId: "user-1",
        actorBotId: "bot-1",
        sourceMessageId: "reply-1",
      }),
    ).toEqual({ kind: "none" });
    expect(messageFindFirst).not.toHaveBeenCalled();
  });

  it("accepts the sole eligible pre-reply card and rejects races, post-reply, and superseding messages", async () => {
    expect(await verifyChatApprovalInTx(makeReader().reader, { ...base, nowMs: NOW })).toBe(true);
    expect(
      await verifyChatApprovalInTx(makeReader({ sourceSeq: 1 }).reader, { ...base, nowMs: NOW }),
    ).toBe(false);
    expect(
      await verifyChatApprovalInTx(
        makeReader({ newerUserMessage: { id: "msg-correction" } }).reader,
        { ...base, nowMs: NOW },
      ),
    ).toBe(false);
    expect(
      await verifyChatApprovalInTx(makeReader({ claimedSteering: { id: "steer-1" } }).reader, {
        ...base,
        nowMs: NOW,
      }),
    ).toBe(false);
    expect(
      await verifyChatApprovalInTx(
        makeReader({
          runs: [
            {
              id: "run-1",
              status: "waiting_input",
              userId: "user-1",
              botId: "bot-1",
              spaceId: "space-1",
              trigger: "user",
            },
            {
              id: "run-2",
              status: "waiting_input",
              userId: "user-1",
              botId: "bot-2",
              spaceId: "space-1",
              trigger: "user",
            },
          ],
          cards: [
            {
              id: "msg-1",
              seq: 1,
              runId: "run-1",
              createdAt: new Date(NOW - 5_000),
              blocks: [
                {
                  kind: "ask",
                  text: "First",
                  approvalEffectId: "eff-1",
                  chatApprovalEligible: true,
                  status: "pending",
                  actions: [
                    { id: "allow", label: "Allow" },
                    { id: "deny", label: "Deny" },
                  ],
                },
              ],
            },
            {
              id: "msg-2",
              seq: 3,
              runId: "run-2",
              createdAt: new Date(NOW - 1_000),
              blocks: [{ kind: "ask", text: "Secret", input: "secret", status: "pending" }],
            },
          ],
        }).reader,
        { ...base, nowMs: NOW },
      ),
    ).toBe(false);
  });

  it("enforces bot ownership and explicit reply/quote targeting in groups", async () => {
    // Bot B cannot answer Bot A's card.
    expect(
      await verifyChatApprovalInTx(makeReader().reader, {
        ...base,
        actorBotId: "bot-2",
        nowMs: NOW,
      }),
    ).toBe(false);

    // Unrelated quote cannot answer Bot A's card, even if it is the sole surviving card.
    expect(
      await verifyChatApprovalInTx(
        makeReader({
          source: {
            id: "reply-1",
            seq: 2,
            authorUserId: "user-1",
            replyToMessageId: "unrelated-msg",
            replyQuotes: null,
          },
        }).reader,
        { ...base, nowMs: NOW },
      ),
    ).toBe(false);

    // Matching quote on Bot A's card succeeds.
    expect(
      await verifyChatApprovalInTx(
        makeReader({
          source: {
            id: "reply-1",
            seq: 2,
            authorUserId: "user-1",
            replyToMessageId: "msg-1",
            replyQuotes: [{ messageId: "msg-1", quote: "Allow sending email?" }],
          },
        }).reader,
        { ...base, nowMs: NOW },
      ),
    ).toBe(true);
  });

  it("rejects purchase effects including bound-direct Stripe charges", async () => {
    expect(
      await verifyChatApprovalInTx(
        makeReader({
          effects: [
            {
              id: "eff-1",
              runId: "run-1",
              spaceId: "space-1",
              kind: CATALOG_APPROVAL_TOOL,
              status: "intended",
              request: boundDirectApprovalRequest(
                {
                  connectorId: "composio",
                  resourceId: "stripe",
                  toolName: "STRIPE_CREATE_CHARGE",
                },
                { amount: 1000, currency: "usd" },
                CATALOG_APPROVAL_TOOL,
              ),
              batchActions: null,
            },
          ],
        }).reader,
        { ...base, nowMs: NOW },
      ),
    ).toBe(false);
  });

  it("evaluates unattended expiry against the live clock when no timestamp is supplied", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const { reader } = makeReader({
      runs: [
        {
          id: "run-1",
          status: "waiting_input",
          userId: "user-1",
          botId: "bot-1",
          spaceId: "space-1",
          trigger: "routine",
        },
      ],
      cards: [
        {
          id: "msg-1",
          seq: 1,
          runId: "run-1",
          threadId: "thread-1",
          role: "bot",
          createdAt: new Date(NOW - UNATTENDED_APPROVAL_EXPIRE_AFTER_MS + 1_000),
          blocks: [
            {
              kind: "ask",
              text: "Allow routine action?",
              approvalEffectId: "eff-1",
              chatApprovalEligible: true,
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
    expect(await verifyChatApprovalInTx(reader, base)).toBe(true);
    vi.setSystemTime(new Date(NOW + 2_000));
    expect(await verifyChatApprovalInTx(reader, base)).toBe(false);
  });
});
