const SPACE = /\s/u;
const BODY = "[data-quote-message-id]";

type Unit = { node: Text; at: number };

/**
 * The non-space characters of a quotable body, each with the text node and offset it came from.
 * A quote is plain text taken from a selection: it keeps line breaks where the page had separate
 * paragraphs, list items or table cells, and spaces where the page collapsed them, while the
 * rendered nodes have neither. Leaving every kind of space out on both sides makes the two
 * comparable, and the units map a match back to the DOM across bold, code and links.
 */
function bodyChars(body: Element) {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let text = "";
  const units: Unit[] = [];
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text;
    // Text a reader cannot see (a screen-reader table summary) is not part of what they selected.
    if (node.parentElement?.closest("[aria-hidden='true'], .rk-sr-only")) continue;
    const value = node.nodeValue ?? "";
    for (let at = 0; at < value.length; at++) {
      const char = value.charAt(at);
      if (SPACE.test(char)) continue;
      text += char;
      units.push({ node, at });
    }
  }
  return { text, units };
}

/**
 * The DOM range covering `quote` in the rendered body of message `messageId` under `row`, or null
 * when it is not there (the message changed, or the quote was taken from another rendering).
 * Only the message's own quotable text is searched, so the reply preview inside the same row and
 * the other messages that share it never match. The first occurrence wins: a saved quote records
 * its text but not where in the message it was taken from.
 */
export function findQuotedRange(row: ParentNode, messageId: string, quote: string): Range | null {
  const needle = quote.replace(/\s+/gu, "");
  if (!needle) return null;
  for (const body of row.querySelectorAll(BODY)) {
    if ((body as HTMLElement).dataset.quoteMessageId !== messageId) continue;
    const { text, units } = bodyChars(body);
    const at = text.indexOf(needle);
    if (at === -1) continue;
    const first = units[at];
    const last = units[at + needle.length - 1];
    if (!first || !last) continue;
    const range = body.ownerDocument.createRange();
    range.setStart(first.node, first.at);
    range.setEnd(last.node, last.at + 1);
    return range;
  }
  return null;
}
