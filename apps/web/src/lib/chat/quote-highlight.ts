import { findQuotedRange } from "./quote-range";

/** The name the passage is registered under; styles.css paints it. */
export const QUOTE_HIGHLIGHT = "rk-quote-jump";
/** The number the passage's colour is scaled by in styles.css, from 0 (clear) to 1 (full). */
const STRENGTH = "--rk-quote-flash";
const HOST_ATTRIBUTE = "data-quote-jump";
export const QUOTE_HIGHLIGHT_MS = 1200;

function supported() {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

/**
 * Briefly paints the passage a quote was taken from, then fades it out, without touching the
 * rendered text: the passage is a range registered with the CSS Custom Highlight API. Returns a
 * function that ends it early (it also ends by itself), or null when nothing was painted: the
 * browser lacks the API, the passage is not in the message, or anything threw. The caller then
 * flashes the whole row instead. Reduced motion holds one colour for the same time.
 */
export function highlightQuotedText(
  row: ParentNode,
  messageId: string,
  quote: string,
  { reducedMotion }: { reducedMotion: boolean },
): (() => void) | null {
  if (!supported()) return null;
  let host: Element | null = null;
  let highlight: Highlight | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let animation: Animation | null = null;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    try {
      animation?.cancel();
      host?.removeAttribute(HOST_ATTRIBUTE);
      // A newer passage may hold the name by now; only remove our own.
      if (highlight && CSS.highlights.get(QUOTE_HIGHLIGHT) === highlight) {
        CSS.highlights.delete(QUOTE_HIGHLIGHT);
      }
    } catch {
      // Nothing left to undo.
    }
  };
  try {
    const range = findQuotedRange(row, messageId, quote);
    const container = range?.commonAncestorContainer;
    host =
      (container instanceof Element ? container : container?.parentElement)?.closest(
        "[data-quote-message-id]",
      ) ?? null;
    if (!range || !host) return null;
    highlight = new Highlight(range);
    CSS.highlights.set(QUOTE_HIGHLIGHT, highlight);
    // The style rule exists only while the passage is shown: a page-wide highlight rule makes
    // every style change on the page restyle all elements.
    host.setAttribute(HOST_ATTRIBUTE, "");
    if (typeof host.animate === "function") {
      // The passage's own pseudo-element cannot be animated, so its colour follows a number
      // inherited from the body, and the number is what fades.
      animation = host.animate(
        reducedMotion
          ? [{ [STRENGTH]: "1" }, { [STRENGTH]: "1" }]
          : [{ [STRENGTH]: "0" }, { [STRENGTH]: "1" }, { [STRENGTH]: "0" }],
        { duration: QUOTE_HIGHLIGHT_MS, fill: "forwards" },
      );
    }
    timer = setTimeout(end, QUOTE_HIGHLIGHT_MS);
    return end;
  } catch {
    end();
    return null;
  }
}
