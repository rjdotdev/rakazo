import { describe, expect, it } from "vitest";
import { MessageBlock } from "./message-blocks.js";

describe("a text block's quote comments", () => {
  it("keeps one comment per quote however many quotes a reply holds", () => {
    const quoteComments = Array.from({ length: 12 }, (_, index) =>
      index % 3 === 0 ? `note ${index}` : null,
    );
    const parsed = MessageBlock.parse({ kind: "text", text: "Why these?", quoteComments });
    expect(parsed).toEqual({ kind: "text", text: "Why these?", quoteComments });
  });

  it("reads a message saved with up to five quotes as before", () => {
    const quoteComments = ["a", null, "c"];
    expect(MessageBlock.parse({ kind: "text", text: "Hi", quoteComments })).toEqual({
      kind: "text",
      text: "Hi",
      quoteComments,
    });
  });
});
