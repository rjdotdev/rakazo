import { describe, expect, it } from "vitest";
import type { PickedAttachment } from "../../composer/pick-attachments-filter";
import type { ComposerContent, QueuedPiece, QueuedQuote, RestoredSends } from "./restore-queued";
import { NOTHING_RESTORED, restoreQueuedSend } from "./restore-queued";

const empty: ComposerContent = { draft: "", quote: null, attachments: [] };
const file = (id: string): PickedAttachment => ({
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  contentBase64: "ZmFrZQ==",
});
const quote = (targetId: string, text: string, comment: string | null = null): QueuedQuote => ({
  targetId,
  text,
  comment,
});
const piece = (order: number, text: string, extra: Partial<QueuedPiece> = {}): QueuedPiece => ({
  order,
  text,
  quote: null,
  attachments: [],
  ...extra,
});

/** Cancels the pieces one after another, in the order given, from `start`. */
function cancel(start: ComposerContent, ...pieces: QueuedPiece[]) {
  let state: { content: ComposerContent; restored: RestoredSends } = {
    content: start,
    restored: NOTHING_RESTORED,
  };
  for (const next of pieces) state = restoreQueuedSend(state.content, state.restored, next);
  return state.content;
}

describe("putting cancelled queued messages back in the composer", () => {
  it("puts back one message's text, quote with its comment, and files", () => {
    const sent = piece(1, "Is this right?", {
      quote: quote("m-1", "the launch moves", "which week?"),
      attachments: [file("a")],
    });

    expect(cancel(empty, sent)).toEqual({
      draft: "Is this right?",
      quote: quote("m-1", "the launch moves", "which week?"),
      attachments: [file("a")],
    });
  });

  it("puts two back in the order they were sent, even when cancelled newest first", () => {
    const first = piece(1, "First", {
      quote: quote("m-1", "alpha", "about alpha"),
      attachments: [file("a")],
    });
    const second = piece(2, "Second", { attachments: [file("b")] });

    const content = cancel(empty, second, first);

    expect(content.draft).toBe("First\n\nSecond");
    expect(content.quote).toEqual(quote("m-1", "alpha", "about alpha"));
    expect(content.attachments.map((attachment) => attachment.id)).toEqual(["a", "b"]);
  });

  it("keeps every quote in sent order when two cancelled messages quote different passages", () => {
    const first = piece(1, "First", { quote: quote("m-1", "alpha", "about alpha") });
    const second = piece(2, "Second", { quote: quote("m-2", "beta") });

    const newestFirst = cancel(empty, second, first);
    const oldestFirst = cancel(empty, first, second);

    // The composer holds one quote: the oldest takes it, the other stays in its message's words.
    for (const content of [newestFirst, oldestFirst]) {
      expect(content.quote).toEqual(quote("m-1", "alpha", "about alpha"));
      expect(content.draft).toBe("First\n\n> beta\n\nSecond");
    }
  });

  it("shows a quote both cancelled messages carry once", () => {
    const first = piece(1, "First", { quote: quote("m-1", "alpha") });
    const second = piece(2, "Second", { quote: quote("m-1", "alpha", "now with a comment") });

    expect(cancel(empty, second, first)).toEqual({
      draft: "First\n\nSecond",
      quote: quote("m-1", "alpha", "now with a comment"),
      attachments: [],
    });
  });

  it("puts restored text before a draft already in the composer, and keeps the draft's own quote", () => {
    const draft: ComposerContent = {
      draft: "half typed",
      quote: quote("m-9", "mine"),
      attachments: [file("mine")],
    };
    const first = piece(1, "First", { quote: quote("m-1", "alpha") });
    const second = piece(2, "Second");

    const content = cancel(draft, second, first);

    expect(content.draft).toBe("> alpha\n\nFirst\n\nSecond\n\nhalf typed");
    expect(content.quote).toEqual(quote("m-9", "mine"));
    expect(content.attachments.map((attachment) => attachment.id)).toEqual(["mine"]);
  });

  it("puts back a message made only of a quote, with nothing added to the words", () => {
    const quoteOnly = piece(1, "", { quote: quote("m-1", "alpha", "look at this") });

    expect(cancel({ ...empty, draft: "typing" }, quoteOnly)).toEqual({
      draft: "typing",
      quote: quote("m-1", "alpha", "look at this"),
      attachments: [],
    });
  });

  it("keeps only the comment of a whole-message reply the composer cannot hold", () => {
    const draft: ComposerContent = { ...empty, quote: quote("m-9", "mine") };
    const reply = piece(1, "Agreed", { quote: quote("m-1", "", "see above") });

    expect(cancel(draft, reply).draft).toBe("see above\n\nAgreed");
  });

  it("puts a later cancel first once the restored words were edited", () => {
    const first = piece(1, "First");
    const second = piece(2, "Second");
    const after = restoreQueuedSend(empty, NOTHING_RESTORED, second);

    const content = restoreQueuedSend(
      { ...after.content, draft: "Second, edited" },
      after.restored,
      first,
    ).content;

    expect(content.draft).toBe("First\n\nSecond, edited");
  });
});
