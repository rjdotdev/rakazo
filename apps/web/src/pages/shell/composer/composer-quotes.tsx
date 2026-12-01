import type { ThreadMessage } from "@rakazo/contracts";
import type { QuoteCard } from "./quote-cards";
import { QuoteCardsRow } from "./quote-cards";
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
 * another place in the row, and opening another quote starts afresh.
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

/** The armed reply's quotes as cards: the first excerpt, then the stacked ones in order. */
export function composerQuoteCards(
  replyTarget: ThreadMessage | null | undefined,
  replyQuote: string | null | undefined,
  replyQuoteComment: string | null | undefined,
  extraQuotes: ReadonlyArray<StackedQuote> | undefined,
): QuoteCard[] {
  if (!replyTarget || !replyQuote) return [];
  return [
    {
      id: `${replyTarget.id}:0`,
      excerpt: replyQuote,
      ...(replyQuoteComment ? { comment: replyQuoteComment } : {}),
    },
    ...(extraQuotes ?? []).map((extra, index) => ({
      id: `${extra.message.id}:${index + 1}`,
      excerpt: extra.text,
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

/** The quote cards above the message field, and the comment pill of the one being edited. */
export function ComposerQuotes({
  cards,
  commentEdit,
  onCancel,
  onRemove,
  onEdit,
  onSetComment,
  onCloseComment,
  focusField,
}: {
  cards: QuoteCard[];
  commentEdit?: QuoteCommentEdit | null;
  /** Drops the whole reply, as removing its last card does. */
  onCancel: () => void;
  onRemove?: (index: number) => void;
  onEdit?: (index: number, anchor: QuoteAnchor) => void;
  onSetComment?: (index: number, comment: string) => void;
  onCloseComment?: () => void;
  focusField: () => void;
}) {
  return (
    <>
      {cards.length > 0 ? (
        <QuoteCardsRow
          cards={cards}
          onRemove={(index, from) => {
            if (cards.length === 1) {
              onCancel();
              return;
            }
            onRemove?.(index);
            if (from === "card") focusField();
          }}
          onEdit={(index, anchor) => onEdit?.(index, anchor)}
          onCancel={onCancel}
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
