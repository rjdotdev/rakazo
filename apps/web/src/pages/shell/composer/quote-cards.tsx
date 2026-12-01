import { useLingui } from "@lingui/react/macro";
import { Button, cn } from "@rakazo/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";
import { chatFindOpen } from "../chat/chat-find-bar";
import {
  cardExcerpt,
  QuoteCardBody,
  QuoteCardList,
  quoteCardControl,
  quoteCardFrame,
  quoteCardInner,
} from "./quote-card-parts";
import type { QuoteAnchor } from "./quote-comment-pill";
import { quoteAnchorOf } from "./quote-comment-pill";
import { QuoteStack } from "./quote-stack";

/** From this many quotes the row rests as a stack; fewer fit in the row with their x buttons. */
const STACK_FROM = 5;

/** One quote waiting above the composer, as the card shows it. */
export type QuoteCard = {
  /** Keeps cards apart across edits; the same words can be quoted from two messages. */
  id: string;
  excerpt: string;
  comment?: string;
};

/**
 * The quotes of the reply as one row of small cards that scrolls sideways when they do not fit,
 * with no limit on how many; from five on they rest as a stack that opens into the row. A card opens its comment for editing; its x drops just that quote,
 * and Escape drops them all.
 */
export function QuoteCardsRow({
  cards,
  onRemove,
  onEdit,
  onCancel,
}: {
  cards: readonly QuoteCard[];
  /**
   * Drops one quote by its place in the row, from a card's x (which leaves with its card) or the
   * stack's x (which keeps the focus while the stack rests, then hands it to the row).
   */
  onRemove: (index: number, from: "card" | "stack") => void;
  /** Reopens the comment of the quote at this place, pointing at where the card is. */
  onEdit: (index: number, anchor: QuoteAnchor) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  // On window and bubbling, so the comment pill (document, capture) closes first and keeps the
  // quotes. The find bar listens on window too, and may have opened after the quotes.
  useEventListener(window, "keydown", (event) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !chatFindOpen(document) &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      onCancel();
    }
  });
  const stacked = cards.length >= STACK_FROM;
  // A new quote never opens the stack; one that falls back to a row starts at rest next time.
  const [expanded, setExpanded] = useState(false);
  if (!stacked && expanded) setExpanded(false);
  const list = useRef<HTMLUListElement>(null);
  const count = useRef(cards.length);
  // Set by the stack's x. That x stays put while the stack rests; once a row is left, the row's
  // first x takes the focus over.
  const refocus = useRef(false);
  // A card added past the edge of the row is brought into view, so the pick is never out of sight.
  useEffect(() => {
    if (cards.length > count.current) {
      list.current?.lastElementChild?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
        behavior: "smooth",
      });
    }
    if (refocus.current && cards.length < count.current) {
      refocus.current = false;
      if (!stacked)
        list.current?.querySelector<HTMLElement>('[data-testid="quote-card-remove"]')?.focus();
    }
    count.current = cards.length;
  }, [cards.length, stacked]);
  const row = (
    <QuoteCardList label={t`Quotes`} testId="quote-cards-row" listRef={list}>
      {cards.map((card, index) => {
        const excerpt = cardExcerpt(card.excerpt);
        return (
          <li key={card.id} data-testid="quote-card" className={quoteCardFrame}>
            <button
              type="button"
              aria-label={t`Edit comment on quote: ${excerpt}`}
              onClick={(event) => onEdit(index, quoteAnchorOf(event.currentTarget))}
              className={cn(quoteCardInner, quoteCardControl, "pe-8")}
            >
              <QuoteCardBody excerpt={excerpt} comment={card.comment} />
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              data-testid="quote-card-remove"
              aria-label={t`Remove quote: ${excerpt}`}
              onClick={() => onRemove(index, "card")}
              className="absolute end-1 top-1 text-muted-foreground"
            >
              <X strokeWidth={2} aria-hidden="true" />
            </Button>
          </li>
        );
      })}
    </QuoteCardList>
  );
  return (
    // The composer's top overlaps the transcript, so the row needs its own backdrop between cards.
    <div className="rk-quote-row-frame mb-2 rounded-xl bg-background">
      <QuoteStack
        count={stacked ? cards.length : 1}
        front={
          cards[0] ? (
            <QuoteCardBody
              excerpt={cardExcerpt(cards[0].excerpt)}
              comment={cards[0].comment}
              textTestId="quote-stack-text"
              commentTestId="quote-stack-comment"
            />
          ) : null
        }
        frontAction={
          cards[0] ? (
            <Button
              variant="ghost"
              size="icon-xs"
              data-testid="quote-stack-remove"
              aria-label={t`Remove quote: ${cardExcerpt(cards[0].excerpt)}`}
              onClick={() => {
                refocus.current = true;
                onRemove(0, "stack");
              }}
              className="absolute end-1 top-1 text-muted-foreground"
            >
              <X strokeWidth={2} aria-hidden="true" />
            </Button>
          ) : null
        }
        row={row}
        expanded={expanded}
        onExpandedChange={setExpanded}
      />
    </div>
  );
}
