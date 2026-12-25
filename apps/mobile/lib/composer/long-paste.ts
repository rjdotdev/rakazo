import type { ComposerMentionBinding, ComposerMentionRange } from "@rakazo/core";
import { editBetween } from "@rakazo/core";

/** A paste longer than this becomes an attached document. */
export const LONG_PASTE_LENGTH = 10_000;

export type LongPaste = {
  text: string;
  /** The whole box with the paste in it. */
  shown: string;
  before: { text: string; bindings: ComposerMentionBinding[]; selection: ComposerMentionRange };
  wrapped: boolean;
};
export type AttachedPaste = LongPaste & { attachedAt: number };

/** By then the paste has left the field, so a similar text is a new paste. */
const PASTE_LEAVES_MS = 1_000;

/**
 * The field can report a key pressed while it still showed a paste that is already a document.
 * Returns the draft with that key and without the paste, or null when the paste has left the field.
 */
export function draftWithoutPaste(paste: AttachedPaste | null, value: string): string | null {
  if (!paste || value === paste.shown || Date.now() - paste.attachedAt > PASTE_LEAVES_MS)
    return null;
  const { text, shown, before } = paste;
  const { start, end, length } = editBetween(shown, value, {});
  if (end - start > text.length / 2) return null;
  const { selection } = before;
  const inDraft = (index: number) =>
    index <= selection.start
      ? index
      : Math.max(selection.end, index - text.length + selection.end - selection.start);
  return (
    before.text.slice(0, inDraft(start)) +
    value.slice(start, start + length) +
    before.text.slice(inDraft(end))
  );
}
