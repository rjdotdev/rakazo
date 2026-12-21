import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { boundDirectApprovalRequest, UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatApprovalReader } from "./chat-approval.js";
import { loadThreadPendingApproval, verifyChatApprovalInTx } from "./chat-approval.js";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

afterEach(() => {
  vi.useRealTimers();
});

const askCard = (overrides: Record<string, unknown> = {}) => ({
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
  ...overrides,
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
  const cards = options?.cards ?? [askCard()];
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
  const effectFindMany = vi.fn(async () => effects);
  const reader = {
    run: { findMany: vi.fn(async () => runs) },
    message: {
      findFirst: messageFindFirst,
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.blocks ? [] : cards,
      ),
    },
    externalEffect: { findMany: effectFindMany },
    steeringMessage: { findFirst: vi.fn(async () => options?.claimedSteering ?? null) },
  } as unknown as ChatApprovalReader;
  return { reader, messageFindFirst, effectFindMany };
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
    ).toBeUndefined();
    expect(messageFindFirst).not.toHaveBeenCalled();
  });

  it("short-circuits follow-up queries when an unanswered secret ask is pending", async () => {
    const { reader, effectFindMany } = makeReader({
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
        askCard(),
        askCard({
          id: "msg-2",
          seq: 3,
          runId: "run-2",
          blocks: [{ kind: "ask", text: "Secret", input: "secret", status: "pending" }],
        }),
      ],
    });
    expect(await verifyChatApprovalInTx(reader, { ...base, nowMs: NOW })).toBe(false);
    expect(effectFindMany).not.toHaveBeenCalled();
  });

  it("accepts the sole eligible pre-reply card and matching same-bot quote", async () => {
    expect(await verifyChatApprovalInTx(makeReader().reader, { ...base, nowMs: NOW })).toBe(true);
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

  it.each([
    ["post-reply card", { sourceSeq: 1 }, {}],
    ["newer user correction", { newerUserMessage: { id: "msg-correction" } }, {}],
    ["claimed steering", { claimedSteering: { id: "steer-1" } }, {}],
    ["wrong bot", {}, { actorBotId: "bot-2" }],
    [
      "unrelated quote",
      {
        source: {
          id: "reply-1",
          seq: 2,
          authorUserId: "user-1",
          replyToMessageId: "unrelated-msg",
          replyQuotes: null,
        },
      },
      {},
    ],
    [
      "bound-direct Stripe charge",
      {
        effects: [
          {
            id: "eff-1",
            runId: "run-1",
            spaceId: "space-1",
            kind: CATALOG_APPROVAL_TOOL,
            status: "intended",
            request: boundDirectApprovalRequest(
              { connectorId: "composio", resourceId: "stripe", toolName: "STRIPE_CREATE_CHARGE" },
              { amount: 1000, currency: "usd" },
              CATALOG_APPROVAL_TOOL,
            ),
            batchActions: null,
          },
        ],
      },
      {},
    ],
  ])("rejects %s", async (_label, readerOpts, inputOpts) => {
    expect(
      await verifyChatApprovalInTx(makeReader(readerOpts).reader, {
        ...base,
        ...inputOpts,
        nowMs: NOW,
      }),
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
      cards: [askCard({ createdAt: new Date(NOW - UNATTENDED_APPROVAL_EXPIRE_AFTER_MS + 1_000) })],
    });
    expect(await verifyChatApprovalInTx(reader, base)).toBe(true);
    vi.setSystemTime(new Date(NOW + 2_000));
    expect(await verifyChatApprovalInTx(reader, base)).toBe(false);
  });
});
