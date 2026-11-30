import { describe, expect, it } from "vitest";
import {
  messageTextFits,
  messageWithQuotesFits,
  messageWithQuotesLength,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
} from "./thread.js";

const LIMIT = THREAD_MESSAGE_TEXT_MAX_LENGTH;

describe("message length with quotes", () => {
  it("counts the text, every quote and every comment once", () => {
    expect(
      messageWithQuotesLength({
        text: "abc",
        quotes: ["de", "f"],
        comments: ["gh", undefined, null, "i"],
      }),
    ).toBe(9);
    expect(messageWithQuotesLength({})).toBe(0);
  });

  it("matches the plain text rule when nothing is quoted", () => {
    expect(messageWithQuotesFits({ text: "a".repeat(LIMIT) })).toBe(
      messageTextFits("a".repeat(LIMIT)),
    );
    expect(messageWithQuotesFits({ text: "a".repeat(LIMIT + 1) })).toBe(false);
  });

  it("accepts a total exactly at the limit and refuses one past it", () => {
    expect(
      messageWithQuotesFits({
        text: "a".repeat(LIMIT - 30),
        quotes: ["q".repeat(20)],
        comments: ["c".repeat(10)],
      }),
    ).toBe(true);
    expect(
      messageWithQuotesFits({
        text: "a".repeat(LIMIT - 30),
        quotes: ["q".repeat(20)],
        comments: ["c".repeat(11)],
      }),
    ).toBe(false);
  });
});
