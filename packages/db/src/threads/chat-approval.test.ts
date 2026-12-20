import { UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatApprovalReader } from "./chat-approval.js";
import { verifyChatApprovalInTx } from "./chat-approval.js";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

afterEach(() => {
  vi.useRealTimers();
});

function makeReader(options?: {
  runs?: Array<Record<string, unknown>>;
  cards?: Array<Record<string, unknown>>;
  effects?: Array<Record<string, unknown>>;
  sourceSeq?: number;
}): ChatApprovalReader {
  const runs = options?.runs ?? [
    { id: "run-1", status: "waiting_input", userId: "user-1", spaceId: "space-1", trigger: "user" },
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
    { id: "eff-1", runId: "run-1", spaceId: "space-1", kind: "send_email", status: "intended" },
  ];
  return {
    run: { findMany: vi.fn(async () => runs) },
    message: {
      findFirst: vi.fn(async () => ({ id: "reply-1", seq: options?.sourceSeq ?? 2 })),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.blocks ? [] : cards,
      ),
    },
    externalEffect: { findMany: vi.fn(async () => effects) },
  } as unknown as ChatApprovalReader;
}

describe("verifyChatApprovalInTx", () => {
  it("accepts the sole eligible pre-reply approval card and rejects races or post-reply cards", async () => {
    const base = {
      threadId: "thread-1",
      spaceId: "space-1",
      runId: "run-1",
      messageId: "msg-1",
      answeredByUserId: "user-1",
      approvalEffectId: "eff-1",
      sourceMessageId: "reply-1",
      nowMs: NOW,
    };
    expect(await verifyChatApprovalInTx(makeReader(), base)).toBe(true);
    expect(await verifyChatApprovalInTx(makeReader({ sourceSeq: 1 }), base)).toBe(false);
    expect(
      await verifyChatApprovalInTx(
        makeReader({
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
        }),
        base,
      ),
    ).toBe(false);
  });

  it("evaluates unattended expiry against the live clock when no timestamp is supplied", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const reader = makeReader({
      runs: [
        {
          id: "run-1",
          status: "waiting_input",
          userId: "user-1",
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
    const base = {
      threadId: "thread-1",
      spaceId: "space-1",
      runId: "run-1",
      messageId: "msg-1",
      answeredByUserId: "user-1",
      approvalEffectId: "eff-1",
      sourceMessageId: "reply-1",
    };
    expect(await verifyChatApprovalInTx(reader, base)).toBe(true);
    vi.setSystemTime(new Date(NOW + 2_000));
    expect(await verifyChatApprovalInTx(reader, base)).toBe(false);
  });
});
