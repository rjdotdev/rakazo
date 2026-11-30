import { AccountExportRecordSchema } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { messageRecord } from "./account-export.js";

const createdAt = new Date("2026-10-01T00:00:00.000Z");
const row = {
  id: "message-1",
  seq: 3,
  role: "user",
  blocks: [{ kind: "text", text: "Why these?" }],
  botId: null,
  replyToMessageId: "parent",
  replyQuote: "first passage",
  extraReplyQuotes: null,
  createdAt,
};
const own = (id: string | null) => id;

describe("an exported message", () => {
  it("carries the comments on its quotes inside its blocks, trimmed and capped", () => {
    const record = messageRecord(
      {
        ...row,
        blocks: [
          {
            kind: "text",
            text: "Why these?",
            quoteComments: [`  ${"c".repeat(900)} `, "  ", " second "],
          },
        ],
        extraReplyQuotes: [
          { messageId: "m2", role: "bot", text: "second passage" },
          { messageId: "m3", role: "bot", text: "third passage" },
        ],
      },
      "thread-1",
      own,
    );
    expect(AccountExportRecordSchema.safeParse(record).success).toBe(true);
    expect(record).toMatchObject({
      blocks: [
        { kind: "text", text: "Why these?", quoteComments: ["c".repeat(500), null, "second"] },
      ],
    });
  });

  it("never copies a comment into the plaintext quote column", () => {
    const record = messageRecord(
      {
        ...row,
        extraReplyQuotes: [
          { messageId: "m2", role: "bot", text: "second passage", comment: "leaked" },
        ],
      },
      "thread-1",
      own,
    );
    expect(
      JSON.stringify((record as { extraReplyQuotes: unknown }).extraReplyQuotes),
    ).not.toContain("leaked");
  });

  it("writes a message from before comments existed as it was", () => {
    const record = messageRecord(row, "thread-1", own);
    expect(record).toEqual({
      type: "message",
      ...row,
      threadId: "thread-1",
      extraReplyQuotes: null,
      createdAt: createdAt.toISOString(),
    });
  });

  it("leaves a value that is not a block list alone", () => {
    expect(messageRecord({ ...row, blocks: {} }, "thread-1", own)).toMatchObject({ blocks: {} });
  });
});
