import { useLingui } from "@lingui/react/macro";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { cn } from "@rakazo/ui-web";
import { ArrowUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isDetachedRange } from "../../../lib/chat/quote-selection";
import { useEventListener } from "../../../lib/use-event-listener";

type Box = { top: number; bottom: number; left: number; right: number };

/**
 * What the pill points at: the selected words it comments on, or the card it reopens. It is read
 * again whenever the page moves, so the pill stays on the words; `rect` is null once they are gone.
 */
export type QuoteAnchor = { node: Node; rect: () => Box | null };

const PILL_GAP = 8;
/** The pill's height and its gap; with less room than this above the words it opens below them. */
const PILL_ROOM = 48;
const EDGE = 8;

/** A live anchor on a selection or an element, which keeps following it after it is copied. */
export function quoteAnchorOf(target: Range | Element): QuoteAnchor {
  if (target instanceof Element) {
    return {
      node: target,
      rect: () => (target.isConnected ? target.getBoundingClientRect() : null),
    };
  }
  const range = target.cloneRange();
  return {
    node: range.commonAncestorContainer,
    rect: () => (isDetachedRange(range) ? null : range.getBoundingClientRect()),
  };
}

/** The part of the window the anchor can be seen in: the window cut by every box that clips it. */
export function visibleArea(node: Node): Box {
  const area = { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
  for (
    let element = node.parentElement;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(element);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const box = element.getBoundingClientRect();
    area.top = Math.max(area.top, box.top);
    area.bottom = Math.min(area.bottom, box.bottom);
    area.left = Math.max(area.left, box.left);
    area.right = Math.min(area.right, box.right);
  }
  return area;
}

/**
 * Where the pill goes for an anchor seen through `area`: above the words with room, else below.
 * Words out of view hide it (null), unless `keepOpen`, which holds it at the edge they left by.
 */
export function placeQuotePill(
  anchor: Box,
  area: Box,
  pillWidth: number,
  keepOpen: boolean,
): { top: number; left: number; above: boolean } | null {
  let { top, bottom } = anchor;
  if (bottom <= area.top || top >= area.bottom) {
    if (!keepOpen) return null;
    top = bottom = bottom <= area.top ? area.top : area.bottom;
  }
  const above = top - PILL_ROOM >= area.top;
  const center = (anchor.left + anchor.right) / 2;
  const left = Math.min(
    Math.max(center, pillWidth / 2 + EDGE),
    window.innerWidth - pillWidth / 2 - EDGE,
  );
  return { top: above ? top - PILL_GAP : bottom + PILL_GAP, left, above };
}

/**
 * The small field that asks for an optional comment on a quote. Enter or the arrow confirms it;
 * Escape or a click elsewhere closes it and leaves the quote as it was.
 */
export function QuoteCommentPill({
  anchor,
  initial = "",
  onSubmit,
  onClose,
}: {
  anchor: QuoteAnchor;
  initial?: string;
  onSubmit: (comment: string) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const label = t`Add an optional comment…`;
  const [value, setValue] = useState(initial);
  const pill = useRef<HTMLDivElement>(null);
  // Read through a ref so the listeners, added once, always call the latest close.
  const close = useRef(onClose);
  close.current = onClose;
  // Placed from the first render, kept open as the field is about to take focus: a hidden field
  // could not take it.
  const [place, setPlace] = useState(() => {
    const rect = anchor.rect();
    return rect && placeQuotePill(rect, visibleArea(anchor.node), 0, true);
  });
  const measure = useCallback(() => {
    const rect = anchor.rect();
    if (!rect) {
      close.current();
      return;
    }
    const keepOpen = Boolean(pill.current?.contains(document.activeElement));
    setPlace(
      placeQuotePill(rect, visibleArea(anchor.node), pill.current?.offsetWidth ?? 0, keepOpen),
    );
  }, [anchor]);
  useLayoutEffect(measure, [measure]);
  useEventListener(window, "resize", measure);
  // Scroll does not bubble: the capture phase hears every scroller the words can move in.
  useEventListener(document, "scroll", measure, { capture: true, passive: true });
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    const element = anchor.node instanceof Element ? anchor.node : anchor.node.parentElement;
    if (element) observer.observe(element);
    if (pill.current) observer.observe(pill.current);
    return () => observer.disconnect();
  }, [anchor, measure]);
  useEventListener(
    document,
    "mousedown",
    (event) => {
      if (event.target instanceof Node && pill.current?.contains(event.target)) return;
      close.current();
    },
    true,
  );
  // Escape closes the pill wherever focus is, before the composer's Escape cancels the reply.
  useEventListener(
    document,
    "keydown",
    (event) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      close.current();
    },
    true,
  );
  return createPortal(
    <div
      ref={pill}
      data-testid="quote-comment-pill"
      data-quote-comment
      style={
        place
          ? { top: place.top, left: place.left }
          : { visibility: "hidden", pointerEvents: "none" }
      }
      className={cn(
        "fixed z-50 flex w-72 max-w-[calc(100vw-1rem)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card py-1 ps-3.5 pe-1 shadow-md",
        place?.above && "-translate-y-full",
      )}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the pill opens to be typed into
        autoFocus
        type="text"
        value={value}
        maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
        placeholder={label}
        aria-label={label}
        dir="auto"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmit(value);
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-body-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <button
        type="button"
        aria-label={t`Add comment`}
        onClick={() => onSubmit(value)}
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card"
      >
        <ArrowUp size={14} strokeWidth={2.25} aria-hidden="true" />
      </button>
    </div>,
    document.body,
  );
}
