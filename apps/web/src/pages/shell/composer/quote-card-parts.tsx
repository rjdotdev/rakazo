import { cn } from "@rakazo/ui-web";
import { TextQuote } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { quoteCardsVertical, verticalQuoteList } from "./quote-layout-experiment";

/**
 * The look of a quote card, shared by the cards above the composer and the cards in a sent
 * reply: a small rounded card, a quotation mark, the quoted words, and an optional comment.
 */
export const quoteCardFrame =
  "relative flex w-56 max-w-full shrink-0 snap-start rounded-xl border border-border bg-muted text-body-sm";

/**
 * The layout of whatever fills the frame, whether a button or plain text; the caller sets the end
 * padding. Only this part fades where the row cuts the card off (styles.css), never the frame's
 * border or a button laid over it.
 */
export const quoteCardInner =
  "rk-quote-card-fade flex min-w-0 flex-1 items-start gap-2 rounded-xl py-1.5 ps-2.5";

/**
 * A card that is a button: a light wash on hover, and a focus ring drawn inside it, where the
 * scrolling row cannot clip it.
 */
export const quoteCardControl =
  "cursor-pointer text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** A card holds two lines of the quoted words; the rest is for the transcript. */
const EXCERPT_CHARS = 200;

/** The quoted words as a card shows them: whitespace collapsed, cut at a fixed length. */
export function cardExcerpt(text: string): string {
  return text.replace(/\s+/gu, " ").slice(0, EXCERPT_CHARS);
}

/**
 * One row of cards that scrolls sideways when they do not fit. The cards snap into place, and
 * the words of a card the row cuts off fade toward the cut, so the row reads as scrollable rather
 * than clipped. In a row too narrow for two cards, a card stops short of the row's width so the
 * next one peeks in. Inside a `rk-quote-row-frame` wide enough, four cards of several fill it.
 */
export function QuoteCardList({
  label,
  testId,
  className,
  children,
  listRef,
  focusable = false,
}: {
  label: string;
  testId: string;
  className?: string;
  children: ReactNode;
  listRef?: Ref<HTMLUListElement>;
  /** For a row with cards focus cannot reach, so the keyboard can still scroll to them. */
  focusable?: boolean;
}) {
  return (
    <ul
      ref={listRef}
      aria-label={label}
      data-testid={testId}
      tabIndex={focusable ? 0 : undefined}
      className={cn(
        "rk-scroll m-0 flex max-w-full snap-mandatory list-none gap-2 p-0 pb-0.5",
        focusable && "rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring",
        quoteCardsVertical()
          ? verticalQuoteList
          : "rk-quote-row snap-x overflow-x-auto [&>li:not(:only-child)]:max-w-[calc(100%-2.5rem)]",
        className,
      )}
    >
      {children}
    </ul>
  );
}

/** What fills a card: the icon, who said it, the quoted words and the comment on them. */
export function QuoteCardBody({
  excerpt,
  label,
  comment,
  textTestId = "quote-card-text",
  commentTestId = "quote-card-comment",
  thumbnail,
}: {
  excerpt: string;
  /** Who said the quoted words, when that is known. */
  label?: string;
  comment?: string;
  textTestId?: string;
  commentTestId?: string;
  /** A small picture ahead of the words, for a quoted photo. */
  thumbnail?: ReactNode;
}) {
  return (
    <>
      <TextQuote
        size={13}
        strokeWidth={2}
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-muted-foreground"
      />
      {thumbnail}
      <span className="min-w-0 flex-1">
        {label ? (
          <span
            data-testid="quote-card-label"
            className="block truncate text-label text-muted-foreground"
            dir="auto"
          >
            {label}
          </span>
        ) : null}
        <span
          data-testid={textTestId}
          className="line-clamp-2 break-words text-foreground"
          dir="auto"
        >
          {excerpt}
        </span>
        {comment ? (
          <span
            data-testid={commentTestId}
            className="block truncate text-label text-muted-foreground"
            dir="auto"
          >
            {comment}
          </span>
        ) : null}
      </span>
    </>
  );
}
