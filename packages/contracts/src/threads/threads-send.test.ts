import { describe, expect, it } from "vitest";
import { threadSendInput } from "./thread-send.js";

describe("threads.send input bounds", () => {
  it("requires nonblank text or an attachment", () => {
    expect(threadSendInput.safeParse({ botId: "bot-1" }).success).toBe(false);
    expect(threadSendInput.safeParse({ botId: "bot-1", text: "  ", artifactIds: [] }).success).toBe(
      false,
    );
    expect(threadSendInput.safeParse({ botId: "bot-1", artifactIds: ["artifact-1"] }).success).toBe(
      true,
    );
  });

  it("accepts a reply made only of a quote, and still refuses an empty send without one", () => {
    const quoted = {
      botId: "bot-1",
      replyToMessageId: "message-1",
      replyQuote: "Some passage",
    };
    expect(threadSendInput.safeParse({ ...quoted, text: "  " }).success).toBe(true);
    expect(threadSendInput.safeParse({ ...quoted, replyQuoteComment: "Why this" }).success).toBe(
      true,
    );
    // A comment is not a quote, and a reply to a whole message quotes nothing.
    expect(threadSendInput.safeParse({ botId: "bot-1", replyQuoteComment: "Why" }).success).toBe(
      false,
    );
    expect(
      threadSendInput.safeParse({ botId: "bot-1", replyToMessageId: "message-1" }).success,
    ).toBe(false);
  });

  it("bounds each quote comment", () => {
    const quoted = { botId: "bot-1", replyToMessageId: "message-1", replyQuote: "Some passage" };
    expect(
      threadSendInput.safeParse({ ...quoted, replyQuoteComment: "c".repeat(500) }).success,
    ).toBe(true);
    expect(
      threadSendInput.safeParse({ ...quoted, replyQuoteComment: "c".repeat(501) }).success,
    ).toBe(false);
    expect(
      threadSendInput.safeParse({
        ...quoted,
        extraReplyQuotes: [{ messageId: "message-2", text: "More", comment: "c".repeat(501) }],
      }).success,
    ).toBe(false);
  });

  it("accepts chat text within the length bound", () => {
    const parsed = threadSendInput.safeParse({ botId: "bot-1", text: "a".repeat(100_000) });
    expect(parsed.success).toBe(true);
  });

  it("rejects chat text past the length bound", () => {
    const parsed = threadSendInput.safeParse({ botId: "bot-1", text: "a".repeat(100_001) });
    expect(parsed.success).toBe(false);
  });
});
