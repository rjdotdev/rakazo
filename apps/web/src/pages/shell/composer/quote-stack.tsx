import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { cn } from "@rakazo/ui-web";
import { Maximize2, Minimize2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useId, useSyncExternalStore } from "react";
import { quoteCardFrame } from "./quote-card-parts";

/** How many cards peek out behind the front one. */
const BACK_CARDS = 2;

const opened = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether the stack under this key is open. Kept outside the component, so a message scrolled out
 * of the transcript and back, or drawn again, keeps the state it was left in.
 */
export function useQuoteStackExpanded(key: string): [boolean, (expanded: boolean) => void] {
  const expanded = useSyncExternalStore(subscribe, () => opened.has(key));
  const setExpanded = useCallback(
    (next: boolean) => {
      if (next) opened.add(key);
      else opened.delete(key);
      for (const listener of listeners) listener();
    },
    [key],
  );
  return [expanded, setExpanded];
}

const cardFace = "flex min-w-0 flex-1 items-start gap-2 rounded-xl py-1.5 ps-2.5 pe-2.5";

/**
 * Several quotes as a stack: the first card in front, the next ones peeking out behind it, and a
 * button above that opens them into their row and folds them back. A single quote is just its row.
 */
export function QuoteStack({
  count,
  front,
  frontAction,
  row,
  expanded,
  onExpandedChange,
}: {
  count: number;
  /** What the card in front shows. The cards behind are blank, so it never cuts their words. */
  front: ReactNode;
  /** A control laid over the end of the card in front, such as its x; it never opens the stack. */
  frontAction?: ReactNode;
  /** The quotes as their scrolling row, shown when the stack is open. */
  row: ReactNode;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { t } = useLingui();
  const region = useId();
  if (count < 2) return row;
  const backs = Math.min(count - 1, BACK_CARDS);
  return (
    <div
      data-testid="quote-stack"
      data-state={expanded ? "open" : "closed"}
      className={cn("max-w-full", expanded ? "flex w-fit flex-col" : "rk-quote-stack mb-1.5 w-56")}
    >
      {/* At rest the button sits at the end of the band the cards behind peek into, beside them. */}
      <button
        type="button"
        data-testid="quote-stack-toggle"
        aria-expanded={expanded}
        aria-controls={region}
        aria-label={expanded ? t`Fold quotes` : t`Show all ${count} quotes`}
        onClick={() => onExpandedChange(!expanded)}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded-full text-label text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          expanded
            ? "mb-1 self-end border border-border bg-muted px-2.5 py-0.5"
            : // Its icon, not its padding, lines up with the end of the card in front.
              "relative z-10 col-start-2 row-start-1 -me-1 self-center px-1 py-0.5",
        )}
      >
        {expanded ? t`Fold` : t`${plural(count, { one: "See all #", other: "See all #" })}`}
        {expanded ? (
          <Minimize2 size={12} strokeWidth={2} aria-hidden="true" />
        ) : (
          <Maximize2 size={12} strokeWidth={2} aria-hidden="true" />
        )}
      </button>
      {expanded ? (
        <div id={region} className="max-w-full">
          {row}
        </div>
      ) : (
        // A pointer opens the stack from anywhere on it; the keyboard has the button.
        // biome-ignore lint/a11y/useKeyWithClickEvents: the toggle button is the keyboard path
        // biome-ignore lint/a11y/noStaticElementInteractions: the toggle button is the keyboard path
        <div
          id={region}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("button")) return;
            onExpandedChange(true);
          }}
          className="rk-quote-stack-cards cursor-pointer"
        >
          {Array.from({ length: backs }, (_, index) => (
            <div
              // The cards behind are only a picture of more quotes; the button names the count.
              key={index}
              data-testid="quote-stack-back"
              aria-hidden="true"
              inert
              className="rk-quote-stack-back rounded-xl border"
              data-depth={index + 1}
            />
          ))}
          <div
            data-testid="quote-stack-front"
            className={cn(quoteCardFrame, "relative w-full shadow-md")}
          >
            <div className={cn(cardFace, frontAction != null && "pe-8")}>{front}</div>
            {frontAction}
          </div>
        </div>
      )}
    </div>
  );
}
