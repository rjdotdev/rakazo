import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  createThreadMessage,
  createThreadMessageInTransaction,
  loadCurrentRunImageMessages,
  loadRunHistoryMessages,
  loadRunSourceAttachmentMessages,
  RunHistoryWriteError,
  storedExtraReplyQuotes,
} from "./messages.js";

function transaction() {
  return {
    thread: { update: vi.fn().mockResolvedValue({ nextMessageSeq: 1, spaceId: "space-1" }) },
    run: { findUnique: vi.fn().mockResolvedValue({ status: "running" }) },
    message: { create: vi.fn().mockResolvedValue({ id: "message-1" }) },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(0),
  };
}

/** The statement that marked the chat unread for the Space's members, if any. */
function unreadFanOut(tx: ReturnType<typeof transaction>) {
  return tx.$executeRaw.mock.calls.find(([sql]) =>
    (sql as TemplateStringsArray).join("?").includes("INSERT INTO thread_reads"),
  );
}

/** The statement that moved the writer's own read position, if any. */
function authorRead(tx: ReturnType<typeof transaction>) {
  return tx.$executeRaw.mock.calls.find(([sql]) =>
    (sql as TemplateStringsArray).join("?").includes("UPDATE thread_reads"),
  );
}

describe("createThreadMessageInTransaction", () => {
  it("marks the chat read for the person who wrote in it, up to their message", async () => {
    const tx = transaction();
    tx.thread.update.mockResolvedValue({ nextMessageSeq: 23, spaceId: "space-1" });
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      blocks: [{ kind: "text", text: "Thanks, that works" }],
      authorUserId: "user-a",
    });
    const [, ...values] = authorRead(tx) ?? [];
    expect(values).toEqual([22, "thread-1", "user-a"]);

    const bot = transaction();
    await createThreadMessageInTransaction(bot as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      blocks: [{ kind: "text", text: "Done" }],
    });
    expect(authorRead(bot)).toBeUndefined();

    const anonymous = transaction();
    await createThreadMessageInTransaction(anonymous as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      blocks: [{ kind: "text", text: "From a webhook" }],
    });
    expect(authorRead(anonymous)).toBeUndefined();
  });

  it("allows an automated bot message to opt out of unread without changing the default", async () => {
    const silent = transaction();
    await createThreadMessageInTransaction(silent as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      blocks: [{ kind: "steps", steps: [{ label: "Checked status", count: 1 }] }],
      markUnread: false,
    });
    expect(unreadFanOut(silent)).toBeUndefined();

    const visible = transaction();
    await createThreadMessageInTransaction(visible as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      blocks: [{ kind: "text", text: "Daily report ready" }],
    });
    expect(unreadFanOut(visible)).toBeDefined();
  });

  it("marks a person's message unread for everyone else in the Space, not them", async () => {
    const tx = transaction();
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      blocks: [{ kind: "text", text: "Saturday works" }],
      authorUserId: "user-a",
    });
    const [, ...values] = unreadFanOut(tx) ?? [];
    expect(values).toEqual(["thread-1", -1, "space-1", "user-a"]);

    const anonymous = transaction();
    await createThreadMessageInTransaction(anonymous as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      blocks: [{ kind: "text", text: "From a webhook" }],
    });
    expect(unreadFanOut(anonymous)).toBeUndefined();
  });

  it("rejects a cancelled run unless the terminal echo opts in", async () => {
    const tx = transaction();
    tx.run.findUnique.mockResolvedValue({ status: "cancelled", startedAt: new Date() });
    const input = {
      threadId: "thread-1",
      role: "bot" as const,
      blocks: [{ kind: "text" as const, text: "Stopped. This stayed queued without starting." }],
      runId: "run-1",
    };
    await expect(
      createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, input),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      ...input,
      allowCancelledRun: true,
    });
    expect(tx.message.create).toHaveBeenCalledOnce();
  });
});

describe("createThreadMessage", () => {
  it("reruns the whole transaction after a mid-write deadlock", async () => {
    const deadlock = Object.assign(new Error("write conflict or a deadlock"), { code: "P2034" });
    const tx = transaction();
    // The sequence already advanced when the insert deadlocks; Postgres rolls both back.
    tx.message.create.mockRejectedValueOnce(deadlock);
    const run = vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx));

    await expect(
      createThreadMessage({ $transaction: run } as unknown as PrismaClient, {
        threadId: "thread-1",
        role: "bot",
        blocks: [{ kind: "text", text: "Done" }],
      }),
    ).resolves.toEqual({ id: "message-1" });
    expect(run).toHaveBeenCalledTimes(2);
    expect(tx.thread.update).toHaveBeenCalledTimes(2);
    expect(tx.message.create).toHaveBeenCalledTimes(2);
  });

  it("does not retry other errors", async () => {
    const run = vi.fn().mockRejectedValue(new Error("unique constraint"));

    await expect(
      createThreadMessage({ $transaction: run } as unknown as PrismaClient, {
        threadId: "thread-1",
        role: "user",
        blocks: [{ kind: "text", text: "hi" }],
      }),
    ).rejects.toThrow("unique constraint");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("loadCurrentRunImageMessages", () => {
  it("skips querying messages when a non-helper run has no source or steering ids", async () => {
    const steeringFindMany = vi.fn().mockResolvedValue([]);
    const messageFindMany = vi.fn();
    const prisma = {
      steeringMessage: { findMany: steeringFindMany },
      message: { findMany: messageFindMany },
    } as unknown as PrismaClient;

    await expect(
      loadCurrentRunImageMessages(prisma, {
        id: "run-1",
        threadId: "thread-1",
        botId: "bot-1",
        trigger: "routine",
        sourceMessageId: null,
      }),
    ).resolves.toEqual([]);
    expect(steeringFindMany).toHaveBeenCalledWith({
      where: { runId: "run-1", botId: "bot-1" },
      select: { messageId: true },
    });
    expect(messageFindMany).not.toHaveBeenCalled();
  });

  it("looks up deduplicated source and steering ids directly by id", async () => {
    const steeringFindMany = vi
      .fn()
      .mockResolvedValue([{ messageId: "m-1" }, { messageId: "m-2" }]);
    const rows = [{ id: "m-1", blocks: [{ kind: "image" }] }];
    const messageFindMany = vi.fn().mockResolvedValue(rows);
    const prisma = {
      steeringMessage: { findMany: steeringFindMany },
      message: { findMany: messageFindMany },
    } as unknown as PrismaClient;

    await expect(
      loadCurrentRunImageMessages(prisma, {
        id: "run-1",
        threadId: "thread-1",
        botId: "bot-1",
        trigger: "user",
        sourceMessageId: "m-1",
      }),
    ).resolves.toEqual(rows);
    expect(messageFindMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        threadId: "thread-1",
        role: "user",
        blocks: { array_contains: [{ kind: "image" }] },
        id: { in: ["m-1", "m-2"] },
      },
      select: { id: true, blocks: true },
      orderBy: { seq: "asc" },
    });
  });

  it("merges and orders id and runId lookups for helper runs without duplicates", async () => {
    const steeringFindMany = vi.fn().mockResolvedValue([{ messageId: "m-3" }]);
    const messageFindMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: "m-3", seq: 3, blocks: [{ kind: "image", n: 3 }] }])
      .mockResolvedValueOnce([
        { id: "m-1", seq: 1, blocks: [{ kind: "image", n: 1 }] },
        { id: "m-3", seq: 3, blocks: [{ kind: "image", n: 3 }] },
      ]);
    const prisma = {
      steeringMessage: { findMany: steeringFindMany },
      message: { findMany: messageFindMany },
    } as unknown as PrismaClient;

    await expect(
      loadCurrentRunImageMessages(prisma, {
        id: "helper-run",
        threadId: "thread-1",
        botId: "bot-1",
        trigger: "helper",
        sourceMessageId: null,
      }),
    ).resolves.toEqual([
      { id: "m-1", blocks: [{ kind: "image", n: 1 }] },
      { id: "m-3", blocks: [{ kind: "image", n: 3 }] },
    ]);
    expect(messageFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ["m-3"] } }) }),
    );
    expect(messageFindMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: expect.objectContaining({ runId: "helper-run" }) }),
    );
  });
});

describe("loadRunSourceAttachmentMessages", () => {
  it("skips querying messages when neither source nor claimed steering rows exist", async () => {
    const steeringFindMany = vi.fn().mockResolvedValue([]);
    const messageFindMany = vi.fn();
    const prisma = {
      steeringMessage: { findMany: steeringFindMany },
      message: { findMany: messageFindMany },
    } as unknown as PrismaClient;

    await expect(
      loadRunSourceAttachmentMessages(prisma, {
        threadId: "thread-1",
        runId: "run-1",
        sourceMessageId: null,
      }),
    ).resolves.toEqual([]);
    expect(messageFindMany).not.toHaveBeenCalled();
  });
});

describe("loadRunHistoryMessages", () => {
  it("omits toolHistory selection and skips run-owner lookup when includeToolHistory is false", async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: "m-2",
          threadId: "t-1",
          seq: 2,
          role: "bot",
          botId: "bot-1",
          runId: "run-prev",
          blocks: [],
          authorUserId: null,
          createdAt: new Date(0),
          replyToMessageId: null,
          replyQuote: null,
          replyTo: null,
          clientNonce: null,
          steeringMessages: [],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "m-1",
          threadId: "t-1",
          seq: 1,
          role: "bot",
          botId: "bot-1",
          runId: "run-old",
          blocks: [],
          authorUserId: null,
          createdAt: new Date(0),
          replyToMessageId: null,
          replyQuote: null,
          replyTo: null,
          clientNonce: null,
          steeringMessages: [],
        },
      ]);
    const runFindMany = vi.fn();
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: "m-2" }])
      .mockResolvedValueOnce([{ id: "m-1" }]);
    const prisma = {
      $queryRaw: queryRaw,
      message: { findMany },
      run: { findMany: runFindMany },
    } as unknown as PrismaClient;

    const loaded = await loadRunHistoryMessages(
      prisma,
      { id: "run-2", threadId: "t-1", botId: "bot-1", userId: "user-1" },
      10,
      undefined,
      { routineId: "routine-1", earlierResults: 1 },
      { includeToolHistory: false },
    );

    expect(findMany).toHaveBeenCalledTimes(2);
    for (const [args] of findMany.mock.calls) {
      expect(args.select).not.toHaveProperty("toolHistory");
    }
    expect(runFindMany).not.toHaveBeenCalled();
    expect(loaded.map((message) => [message.id, message.toolHistory])).toEqual([
      ["m-2", null],
      ["m-1", null],
    ]);
  });

  it("selects toolHistory and filters owners by default", async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "m-1",
        threadId: "t-1",
        seq: 1,
        role: "bot",
        botId: "bot-1",
        runId: "run-other",
        blocks: [],
        toolHistory: '{"calls":[]}',
        authorUserId: null,
        createdAt: new Date(0),
        replyToMessageId: null,
        replyQuote: null,
        replyTo: null,
        clientNonce: null,
        steeringMessages: [],
      },
    ]);
    const runFindMany = vi.fn().mockResolvedValue([{ id: "run-other", userId: "user-2" }]);
    const prisma = {
      message: { findMany },
      run: { findMany: runFindMany },
    } as unknown as PrismaClient;

    const loaded = await loadRunHistoryMessages(
      prisma,
      { id: "run-2", threadId: "t-1", botId: "bot-1", userId: "user-1" },
      10,
    );

    expect(findMany.mock.calls[0]?.[0]?.select).toHaveProperty("toolHistory", true);
    expect(runFindMany).toHaveBeenCalledOnce();
    expect(loaded[0]?.toolHistory).toBeNull();
  });
});

describe("quote comments", () => {
  const quoted = {
    threadId: "thread-1",
    role: "user" as const,
    authorUserId: "user-a",
    replyToMessageId: "parent",
    replyQuote: "first passage",
  };

  it("seals each comment into the blocks and keeps the plaintext quote columns free of them", async () => {
    const tx = transaction();
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      ...quoted,
      blocks: [{ kind: "text", text: "Why these?" }],
      replyQuoteComment: "  The first one matters  ",
      extraReplyQuotes: [
        { messageId: "m2", role: "bot", text: "second passage", comment: "Second note" },
        { messageId: "m3", role: "user", text: "third passage" },
      ],
    });
    const { data } = tx.message.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(data.blocks).toEqual([
      {
        kind: "text",
        text: "Why these?",
        quoteComments: ["The first one matters", "Second note"],
      },
    ]);
    expect(data.extraReplyQuotes).toEqual([
      { messageId: "m2", role: "bot", text: "second passage" },
      { messageId: "m3", role: "user", text: "third passage" },
    ]);
    const { blocks: _sealed, ...plain } = data;
    const columns = JSON.stringify(plain);
    expect(columns).not.toContain("first one matters");
    expect(columns).not.toContain("Second note");
  });

  it("carries the comments on an empty text block for a reply made only of quotes", async () => {
    const tx = transaction();
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      ...quoted,
      blocks: [],
      replyQuoteComment: "Just this",
    });
    const { data } = tx.message.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(data.blocks).toEqual([{ kind: "text", text: "", quoteComments: ["Just this"] }]);
  });

  it("writes a message with no comments exactly as before", async () => {
    const tx = transaction();
    const blocks = [{ kind: "text" as const, text: "Hello" }];
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      ...quoted,
      blocks,
      replyQuoteComment: "   ",
      extraReplyQuotes: [{ messageId: "m2", role: "bot", text: "second passage" }],
    });
    const { data } = tx.message.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(data.blocks).toEqual(blocks);
  });

  it("reads further quotes without a comment a plaintext row may hold", () => {
    expect(
      storedExtraReplyQuotes({
        id: "message-1",
        extraReplyQuotes: [
          { messageId: "m2", role: "bot", text: "second passage", comment: "x".repeat(900) },
        ],
      }),
    ).toEqual([{ messageId: "m2", role: "bot", text: "second passage" }]);
    expect(storedExtraReplyQuotes({ id: "message-2", extraReplyQuotes: null })).toEqual([]);
    const many = Array.from({ length: 12 }, (_, index) => ({
      messageId: `m${index}`,
      role: "bot",
      text: `passage ${index}`,
    }));
    expect(storedExtraReplyQuotes({ id: "message-4", extraReplyQuotes: many })).toEqual(many);
    expect(
      storedExtraReplyQuotes({
        id: "message-3",
        extraReplyQuotes: [{ messageId: "m2", role: "bot", text: "second passage" }],
      }),
    ).toEqual([{ messageId: "m2", role: "bot", text: "second passage" }]);
  });
});

describe("run history and quote comments", () => {
  const stored = (blocks: unknown, extra: Record<string, unknown> = {}) => ({
    id: "m-1",
    threadId: "t-1",
    seq: 1,
    role: "user",
    botId: null,
    runId: null,
    blocks,
    authorUserId: "user-1",
    createdAt: new Date(0),
    replyToMessageId: "parent",
    replyQuote: "first passage",
    extraReplyQuotes: [{ messageId: "o", role: "bot", text: "second passage" }],
    replyTo: null,
    clientNonce: null,
    steeringMessages: [],
    toolHistory: null,
    ...extra,
  });
  const load = async (row: unknown, routine?: { routineId: string; earlierResults: number }) => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "m-1" }]),
      message: { findMany: vi.fn().mockResolvedValue([row]) },
      run: { findMany: vi.fn() },
    } as unknown as PrismaClient;
    return loadRunHistoryMessages(
      prisma,
      { id: "run-2", threadId: "t-1", botId: "bot-1", userId: "user-1" },
      10,
      undefined,
      routine,
      { includeToolHistory: false },
    );
  };

  it("hands the comments over beside their quotes, capped, with the carrier out of the blocks", async () => {
    const [message] = await load(
      stored([{ kind: "text", text: "Why?", quoteComments: [`  ${"c".repeat(900)}`, " Second "] }]),
    );
    expect(message).toMatchObject({
      blocks: [{ kind: "text", text: "Why?" }],
      replyQuoteComment: "c".repeat(500),
      extraReplyQuotes: [
        { messageId: "o", role: "bot", text: "second passage", comment: "Second" },
      ],
    });
  });

  it("gives a reply made only of quotes no empty text block", async () => {
    const [message] = await load(
      stored([{ kind: "text", text: "", quoteComments: ["Only this"] }]),
    );
    expect(message?.blocks).toEqual([]);
    expect(message?.replyQuoteComment).toBe("Only this");
  });

  it("reads a message from before comments existed as it was", async () => {
    const blocks = [{ kind: "text", text: "Plain" }];
    const [message] = await load(stored(blocks));
    expect(message?.blocks).toEqual(blocks);
    expect(message?.replyQuoteComment).toBeUndefined();
    expect(message?.extraReplyQuotes).toEqual([
      { messageId: "o", role: "bot", text: "second passage" },
    ]);
  });

  it("reads no comment into a routine run, which reads no quotes", async () => {
    const [message] = await load(
      stored([{ kind: "text", text: "Why?", quoteComments: ["Private"] }], {
        role: "user",
      }),
      { routineId: "routine-1", earlierResults: 0 },
    );
    expect(message?.replyQuoteComment).toBeUndefined();
    expect(JSON.stringify(message)).not.toContain("Private");
  });
});
