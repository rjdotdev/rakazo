import { useLingui } from "@lingui/react/macro";
import { cn } from "@rakazo/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  cardExcerpt,
  QuoteCardBody,
  QuoteCardList,
  quoteCardFrame,
  quoteCardInner,
} from "./quote-card-parts";
import type { QuoteAnchor } from "./quote-comment-pill";
import { quoteAnchorOf } from "./quote-comment-pill";

/** One quote waiting above the composer, as the card shows it. */
export type QuoteCard = {
  /** Keeps cards apart across edits; the same words can be quoted from two messages. */
  id: string;
  excerpt: string;
  comment?: string;
};

/**
 * The quotes of the reply as one row of small cards that scrolls sideways when they do not fit,
 * with no limit on how many. A card opens its comment for editing; its x drops just that quote,
 * and Escape drops them all.
 */
export function QuoteCardsRow({
  cards,
  onRemove,
  onEdit,
  onCancel,
}: {
  cards: readonly QuoteCard[];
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
  const list = useRef<HTMLUListElement>(null);
  const count = useRef(cards.length);
  // A card added past the edge of the row is brought into view, so the pick is never out of sight.
  useEffect(() => {
    if (cards.length > count.current) {
      list.current?.lastElementChild?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
        behavior: "smooth",
      });
    }
    count.current = cards.length;
  }, [cards.length]);
  return (
    <QuoteCardList label={t`Quotes`} testId="quote-cards-row" className="mb-2" listRef={list}>
      {cards.map((card, index) => {
        const excerpt = cardExcerpt(card.excerpt);
        return (
          <li key={card.id} data-testid="quote-card" className={quoteCardFrame}>
            <button
              type="button"
              aria-label={t`Edit comment on quote: ${excerpt}`}
              onClick={(event) => onEdit(index, quoteAnchorOf(event.currentTarget))}
              className={cn(
                quoteCardInner,
                "pe-7 text-start",
                "outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              <QuoteCardBody excerpt={excerpt} comment={card.comment} />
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
    </QuoteCardList>
  );
}
