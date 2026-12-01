import type { ThreadMessage } from "@rakazo/contracts";
import type { QuoteCard } from "./quote-cards";
import { QuoteStrips } from "./quote-cards";
import type { QuoteAnchor } from "./quote-comment-pill";
import { QuoteCommentPill } from "./quote-comment-pill";

/** An excerpt stacked after the first, with its own optional comment. */
export type StackedQuote = { message: ThreadMessage; text: string; comment?: string };

/** The quote whose comment is open for editing, by its place, and where to show the pill. */
export type QuoteCommentEdit = { index: number; anchor: QuoteAnchor };

const openings = new WeakMap<QuoteAnchor, number>();
let lastOpening = 0;
/**
 * One key per opening of the comment pill, so its typed comment survives its quote moving to
 * another place among the quotes, and opening another quote starts afresh.
 */
function openingOf(anchor: QuoteAnchor) {
  let opening = openings.get(anchor);
  if (opening === undefined) {
    lastOpening += 1;
    opening = lastOpening;
    openings.set(anchor, opening);
  }
  return opening;
}

const pickIds = new WeakMap<object, string>();
let lastPick = 0;
/** One strip id per pick, so a strip keeps its element when the quotes ahead of it go. */
function pickId(pick: object) {
  let id = pickIds.get(pick);
  if (id === undefined) {
    lastPick += 1;
    id = `pick-${lastPick}`;
    pickIds.set(pick, id);
  }
  return id;
}

/**
 * Gives a pick's edited copy the same strip id, so the strip keeps its element (and the focus
 * inside it) while sends still tell the copy from the pick they carried.
 */
export function keepStripId(pick: object, edited: object) {
  pickIds.set(edited, pickId(pick));
}

/**
 * The armed reply's quotes as strips: the first excerpt, then the stacked ones in order. `replyPick`
 * is the pick the first quote came from; a stacked quote is its own pick. `authorOf` names who
 * wrote a quoted message.
 */
export function composerQuoteCards(
  replyTarget: ThreadMessage | null | undefined,
  replyQuote: string | null | undefined,
  replyQuoteComment: string | null | undefined,
  extraQuotes: ReadonlyArray<StackedQuote> | undefined,
  replyPick?: object | null,
  authorOf?: (message: ThreadMessage) => string | undefined,
): QuoteCard[] {
  if (!replyTarget || !replyQuote) return [];
  const author = (message: ThreadMessage) => {
    const name = authorOf?.(message);
    return name ? { author: name } : {};
  };
  return [
    {
      id: replyPick ? pickId(replyPick) : `${replyTarget.id}:0`,
      excerpt: replyQuote,
      ...author(replyTarget),
      ...(replyQuoteComment ? { comment: replyQuoteComment } : {}),
    },
    ...(extraQuotes ?? []).map((extra) => ({
      id: pickId(extra),
      excerpt: extra.text,
      ...author(extra.message),
      ...(extra.comment ? { comment: extra.comment } : {}),
    })),
  ];
}

/** The whole stack as one value: adding, dropping, reordering or commenting a quote changes it. */
export function stackedQuotesKey(extraQuotes: ReadonlyArray<StackedQuote> | undefined): string {
  return JSON.stringify(
    (extraQuotes ?? []).map((extra) => [extra.message.id, extra.text, extra.comment ?? null]),
  );
}

/**
 * The quote strips above the message field, and the comment pill a quote opens right after it is
 * picked.
 */
export function ComposerQuotes({
  cards,
  commentEdit,
  onCancel,
  onRemove,
  onSetComment,
  onCloseComment,
  focusField,
  accent,
}: {
  cards: QuoteCard[];
  commentEdit?: QuoteCommentEdit | null;
  /** Drops the whole reply, as removing its last strip does. */
  onCancel: () => void;
  onRemove?: (index: number) => void;
  onSetComment?: (index: number, comment: string) => void;
  onCloseComment?: () => void;
  focusField: () => void;
  /** The bot's colour, which the strips' reply marks wear. */
  accent?: { background: string; foreground: string };
}) {
  return (
    <>
      {cards.length > 0 ? (
        <QuoteStrips
          cards={cards}
          onRemove={(index) => {
            if (cards.length === 1) onCancel();
            else onRemove?.(index);
          }}
          onSetComment={(index, comment) => onSetComment?.(index, comment)}
          onCancel={onCancel}
          focusField={focusField}
          accent={accent}
        />
      ) : null}
      {commentEdit && cards[commentEdit.index] ? (
        <QuoteCommentPill
          key={openingOf(commentEdit.anchor)}
          anchor={commentEdit.anchor}
          initial={cards[commentEdit.index]?.comment ?? ""}
          onSubmit={(comment) => {
            onSetComment?.(commentEdit.index, comment);
            onCloseComment?.();
            focusField();
          }}
          onClose={() => {
            onCloseComment?.();
            focusField();
          }}
        />
      ) : null}
    </>
  );
}
