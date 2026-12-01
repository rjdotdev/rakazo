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
  cards,
  row,
  expanded,
  onExpandedChange,
}: {
  count: number;
  /** What each card shows, in order; the stack draws the first few. */
  cards: readonly ReactNode[];
  /** The quotes as their scrolling row, shown when the stack is open. */
  row: ReactNode;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { t } = useLingui();
  const region = useId();
  if (count < 2) return row;
  const backs = cards.slice(1, 1 + BACK_CARDS);
  return (
    <div
      data-testid="quote-stack"
      data-state={expanded ? "open" : "closed"}
      className={cn("flex w-fit max-w-full flex-col", !expanded && "rk-quote-stack")}
    >
      {/* Cards fanned on hover reach up here, so the button stays above them on its own backdrop. */}
      <div className="relative z-10 mb-1 flex justify-end">
        <button
          type="button"
          data-testid="quote-stack-toggle"
          aria-expanded={expanded}
          aria-controls={region}
          aria-label={expanded ? t`Fold quotes` : t`Show all ${count} quotes`}
          onClick={() => onExpandedChange(!expanded)}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded-full text-label text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            expanded ? "border border-border bg-muted px-2.5 py-0.5" : "bg-background px-1 py-0.5",
          )}
        >
          {expanded ? t`Fold` : t`See all`}
          {expanded ? (
            <Minimize2 size={12} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Maximize2 size={12} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      </div>
      <div id={region} className="max-w-full">
        {expanded ? (
          row
        ) : (
          // A pointer opens the stack from anywhere on it; the keyboard has the button above.
          // biome-ignore lint/a11y/useKeyWithClickEvents: the toggle button is the keyboard path
          // biome-ignore lint/a11y/noStaticElementInteractions: the toggle button is the keyboard path
          <div
            onClick={() => onExpandedChange(true)}
            className="rk-quote-stack-cards relative w-56 max-w-full cursor-pointer"
          >
            {backs.map((card, index) => (
              <div
                // The cards behind are only a picture of more quotes; the button names the count.
                key={index}
                data-testid="quote-stack-back"
                aria-hidden="true"
                inert
                className={cn(
                  quoteCardFrame,
                  "rk-quote-stack-back absolute inset-x-0 w-auto overflow-hidden",
                )}
                data-depth={index + 1}
              >
                <div className={cardFace}>{card}</div>
              </div>
            ))}
            <div
              data-testid="quote-stack-front"
              className={cn(quoteCardFrame, "relative w-full shadow-md")}
            >
              <div className={cardFace}>{cards[0]}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
