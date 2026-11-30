import type { MessageBlock } from "@rakazo/contracts";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  cleanedQuoteComments,
  normalizeQuoteComment,
  quoteCommentsOf,
  withoutQuoteComments,
  withQuoteComments,
} from "./quote-comments.js";

const text = (value: string, extra: object = {}) =>
  ({ kind: "text", text: value, ...extra }) as MessageBlock;

describe("normalizeQuoteComment", () => {
  it("trims, drops empty and non-string comments, and caps the length", () => {
    expect(normalizeQuoteComment("  why this  ")).toBe("why this");
    expect(normalizeQuoteComment("   ")).toBeUndefined();
    expect(normalizeQuoteComment("")).toBeUndefined();
    expect(normalizeQuoteComment(null)).toBeUndefined();
    expect(normalizeQuoteComment(12)).toBeUndefined();
    expect(normalizeQuoteComment("c".repeat(900))).toHaveLength(REPLY_QUOTE_COMMENT_MAX_LENGTH);
  });

  it("does not cut a surrogate pair in half at the cap", () => {
    const capped = normalizeQuoteComment(`${"c".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH - 1)}😀`);
    expect(capped).toBe("c".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH - 1));
  });
});

describe("quote comments inside the blocks", () => {
  it("carries the comments on the text block and reads them back by position", () => {
    const blocks = withQuoteComments([text("Hello")], {
      first: " First ",
      extras: [undefined, "Third"],
    });
    expect(blocks).toEqual([text("Hello", { quoteComments: ["First", null, "Third"] })]);
    expect(quoteCommentsOf(blocks)).toEqual({ first: "First", extras: [undefined, "Third"] });
  });

  it("leaves the blocks alone when no quote has a comment", () => {
    expect(withQuoteComments([text("Hello")], { first: "  ", extras: [undefined] })).toEqual([
      text("Hello"),
    ]);
    expect(quoteCommentsOf([text("Hello")])).toEqual({ first: undefined, extras: [] });
  });

  it("opens an empty text block for a reply that has no text of its own", () => {
    const image = { kind: "image", artifactId: "a1", name: "x.png" } as unknown as MessageBlock;
    expect(withQuoteComments([image], { first: "Why" })).toEqual([
      text("", { quoteComments: ["Why"] }),
      image,
    ]);
    expect(withQuoteComments([], { first: "Why" })).toEqual([text("", { quoteComments: ["Why"] })]);
  });

  it("replaces comments already stored rather than adding to them", () => {
    const stored = [text("Hi", { quoteComments: ["Old", "Older"] })];
    expect(withQuoteComments(stored, { first: "New" })).toEqual([
      text("Hi", { quoteComments: ["New"] }),
    ]);
    expect(withQuoteComments(stored, {})).toEqual([text("Hi")]);
  });

  it("reads stored comments defensively and caps them", () => {
    const long = "c".repeat(900);
    expect(
      quoteCommentsOf([text("Hi", { quoteComments: [`  ${long}`, 4, null, " ", "ok"] })]),
    ).toEqual({
      first: "c".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH),
      extras: [undefined, undefined, undefined, "ok"],
    });
    expect(quoteCommentsOf("not blocks")).toEqual({ first: undefined, extras: [] });
    expect(quoteCommentsOf([null, 3, { kind: "text", text: "x", quoteComments: "no" }])).toEqual({
      first: undefined,
      extras: [],
    });
  });

  it("strips the carrier for clients, dropping the text block that only carried it", () => {
    expect(withoutQuoteComments([text("Hi", { quoteComments: ["Why"] })])).toEqual([text("Hi")]);
    const image = { kind: "image", artifactId: "a1", name: "x.png" } as unknown as MessageBlock;
    expect(withoutQuoteComments([text("", { quoteComments: ["Why"] }), image])).toEqual([image]);
    // An empty text block that carries nothing is somebody else's and stays.
    expect(withoutQuoteComments([text("")])).toEqual([text("")]);
  });
});

describe("cleanedQuoteComments", () => {
  it("trims, caps and drops blank comments, and keeps every quote's comment", () => {
    const blocks = [
      text("Hello", {
        quoteComments: [`  ${"a".repeat(800)}  `, "  ", " kept ", 4, null, "six", "seven"],
      }),
    ];
    expect(cleanedQuoteComments(blocks)).toEqual([
      text("Hello", {
        quoteComments: ["a".repeat(500), null, "kept", null, null, "six", "seven"],
      }),
    ]);
  });

  it("keeps the comments of twelve quotes, in order", () => {
    const comments = Array.from({ length: 12 }, (_, index) => `note ${index}`);
    expect(cleanedQuoteComments([text("Hello", { quoteComments: comments })])).toEqual([
      text("Hello", { quoteComments: comments }),
    ]);
  });

  it("removes a carrier left with nothing, and leaves blocks without one alone", () => {
    expect(cleanedQuoteComments([text("Hello", { quoteComments: ["  ", null] })])).toEqual([
      text("Hello"),
    ]);
    const plain = [text("Hello"), { kind: "card", title: "x" }];
    expect(cleanedQuoteComments(plain)).toEqual(plain);
  });
});
