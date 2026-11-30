import { useLingui } from "@lingui/react/macro";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { cn } from "@rakazo/ui-web";
import { ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Where the pill points: the selection it comments on, or the card it reopens. */
export type QuoteAnchor = { top: number; bottom: number; left: number; width: number };

const PILL_GAP = 8;

/** The anchor of an element or range, kept as plain numbers so it outlives the element. */
export function quoteAnchorOf(target: { getBoundingClientRect(): DOMRect }): QuoteAnchor {
  const { top, bottom, left, width } = target.getBoundingClientRect();
  return { top, bottom, left, width };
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
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => setWidth(pill.current?.offsetWidth ?? 0), []);
  // Read through a ref so the listener, added once, always calls the latest close.
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && pill.current?.contains(event.target)) return;
      close.current();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    return () => document.removeEventListener("mousedown", onPointerDown, true);
  }, []);
  const above = anchor.top >= 56;
  const center = anchor.left + anchor.width / 2;
  const left = Math.min(Math.max(center, width / 2 + 8), window.innerWidth - width / 2 - 8);
  return createPortal(
    <div
      ref={pill}
      data-testid="quote-comment-pill"
      data-quote-comment
      style={{ top: above ? anchor.top - PILL_GAP : anchor.bottom + PILL_GAP, left }}
      className={cn(
        "fixed z-50 flex w-72 max-w-[calc(100vw-1rem)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card py-1 ps-3.5 pe-1 shadow-md",
        above && "-translate-y-full",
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
          } else if (event.key === "Escape") {
            // Handled here, so the composer's own Escape does not also cancel the reply.
            event.preventDefault();
            onClose();
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-body-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <button
        type="button"
        aria-label={t`Add comment`}
        onClick={() => onSubmit(value)}
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground hover:opacity-90"
      >
        <ArrowUp size={14} strokeWidth={2.25} aria-hidden="true" />
      </button>
    </div>,
    document.body,
  );
}
