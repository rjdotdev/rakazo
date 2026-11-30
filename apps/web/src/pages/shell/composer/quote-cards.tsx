import { useLingui } from "@lingui/react/macro";
import { EXTRA_REPLY_QUOTES_MAX } from "@rakazo/contracts";
import { cn } from "@rakazo/ui-web";
import { TextQuote, X } from "lucide-react";
import { useEffect } from "react";
import type { QuoteAnchor } from "./quote-comment-pill";
import { quoteAnchorOf } from "./quote-comment-pill";

/** One quote waiting above the composer, as the card shows it. */
export type QuoteCard = {
  /** Keeps cards apart across edits; the same words can be quoted from two messages. */
  id: string;
  excerpt: string;
  comment?: string;
};

/** The first quote and every one stacked after it, as the server accepts them on one reply. */
export const QUOTES_PER_REPLY = EXTRA_REPLY_QUOTES_MAX + 1;

/** A card holds one line of excerpt; the rest is for the transcript. */
const EXCERPT_CHARS = 200;

/**
 * The quotes of the reply as one row of small cards that scrolls sideways when full. A card
 * opens its comment for editing; its x drops just that quote, and Escape drops them all.
 */
export function QuoteCardsRow({
  cards,
  limit,
  onRemove,
  onEdit,
  onCancel,
}: {
  cards: readonly QuoteCard[];
  /** The most quotes one reply holds; a full row says so. */
  limit: number;
  /** Drops one quote by its place in the row. */
  onRemove: (index: number) => void;
  /** Reopens the comment of the quote at this place, pointing at where the card is. */
  onEdit: (index: number, anchor: QuoteAnchor) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  // Subscribed again whenever onCancel changes, so it stays after Escape handlers mounted since.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <>
      <ul
        aria-label={t`Quotes`}
        data-testid="quote-cards-row"
        className="m-0 mb-2 flex list-none gap-2 overflow-x-auto p-0 pb-0.5"
      >
        {cards.map((card, index) => {
          const excerpt = card.excerpt.replace(/\s+/gu, " ").slice(0, EXCERPT_CHARS);
          return (
            <li
              key={card.id}
              data-testid="quote-card"
              className="relative flex w-56 shrink-0 rounded-xl border border-border bg-muted text-body-sm"
            >
              <button
                type="button"
                aria-label={t`Edit comment on quote: ${excerpt}`}
                onClick={(event) => onEdit(index, quoteAnchorOf(event.currentTarget))}
                className={cn(
                  "flex min-w-0 flex-1 items-start gap-2 rounded-xl py-1.5 ps-2.5 pe-7 text-start",
                  "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                <TextQuote
                  size={13}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-muted-foreground" dir="auto">
                    {excerpt}
                  </span>
                  {card.comment ? (
                    <span
                      data-testid="quote-card-comment"
                      className="block truncate text-label text-muted-foreground/70"
                      dir="auto"
                    >
                      {card.comment}
                    </span>
                  ) : null}
                </span>
              </button>
              <button
                type="button"
                data-testid="quote-card-remove"
                aria-label={t`Remove quote: ${excerpt}`}
                onClick={() => onRemove(index)}
                className="absolute end-1.5 top-1.5 rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {cards.length >= limit ? (
        // Further selections are ignored once the row is full; say so instead of doing nothing.
        <p
          data-testid="reply-stack-limit"
          role="status"
          className="mb-2 px-3 text-label text-muted-foreground"
        >
          {t`Up to ${limit} quotes per reply`}
        </p>
      ) : null}
    </>
  );
}
