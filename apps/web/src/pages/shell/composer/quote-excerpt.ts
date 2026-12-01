/** A strip or well holds one line of the quoted words; the rest is for the transcript. */
const EXCERPT_CHARS = 200;

/** The quoted words as a strip or well shows them: whitespace collapsed, cut at a fixed length. */
export function quoteExcerpt(text: string): string {
  return text.replace(/\s+/gu, " ").slice(0, EXCERPT_CHARS);
}
