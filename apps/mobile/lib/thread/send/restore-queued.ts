import type { PickedAttachment } from "../../composer/pick-attachments-filter";

export type QueuedQuote = { targetId: string; text: string; comment: string | null };

/** A cancelled queued message; `order` is its place in the order it was sent. */
export type QueuedPiece = {
  order: number;
  text: string;
  quote: QueuedQuote | null;
  attachments: PickedAttachment[];
};

export type ComposerContent = {
  draft: string;
  quote: QueuedQuote | null;
  attachments: PickedAttachment[];
};

/**
 * What earlier cancels put back: their messages, the words they wrote at the start of the draft,
 * and which of them holds the composer's one quote.
 */
export type RestoredSends = { pieces: QueuedPiece[]; block: string; quoteFrom: number | null };

export const NOTHING_RESTORED: RestoredSends = { pieces: [], block: "", quoteFrom: null };

const GAP = "\n\n";

const sameQuote = (a: QueuedQuote | null, b: QueuedQuote | null) =>
  Boolean(a && b && a.targetId === b.targetId && a.text === b.text);

/** A quote the composer cannot hold as its quote stays in the words, so nothing is lost. */
export function quotedWords({ text, comment }: QueuedQuote) {
  // A reply to a whole message quotes no words; only its comment has any to keep.
  if (!text) return comment ?? "";
  const lines = text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return comment ? `${lines}${GAP}${comment}` : lines;
}

function piecesText(pieces: QueuedPiece[], held: QueuedQuote | null) {
  const shown: QueuedQuote[] = held ? [held] : [];
  return pieces
    .map(({ quote, text }) => {
      const kept = quote && shown.find((other) => sameQuote(other, quote));
      if (quote && !kept) shown.push(quote);
      // A repeated quote shows once; a different comment on it stays with its own message.
      const words = !quote
        ? ""
        : !kept
          ? quotedWords(quote)
          : quote.comment && quote.comment !== kept.comment
            ? quote.comment
            : "";
      return [words, text].filter(Boolean).join(GAP);
    })
    .filter(Boolean)
    .join(GAP);
}

/**
 * Puts a cancelled queued message back in the composer. Everything cancelled comes back in the
 * order it was sent, whatever order it was cancelled in, ahead of a draft typed since, so the
 * draft is not buried. The composer holds one quote: the oldest cancelled message's quote takes it
 * unless the draft has its own, and any other quote stays in its message's words. Once the
 * restored words are edited they count as the draft, and a later cancel goes before them.
 */
export function restoreQueuedSend(
  content: ComposerContent,
  restored: RestoredSends,
  piece: QueuedPiece,
): { content: ComposerContent; restored: RestoredSends } {
  const intact =
    !restored.block ||
    content.draft === restored.block ||
    content.draft.startsWith(restored.block + GAP);
  const earlier = intact ? restored : NOTHING_RESTORED;
  const rest = content.draft.slice(earlier.block.length).replace(/^\s+/, "");
  const pieces = [...earlier.pieces, piece].sort((a, b) => a.order - b.order);
  const holder = earlier.pieces.find((other) => other.order === earlier.quoteFrom);
  // A quote restored earlier counts as restored only while the composer still holds it.
  const quoteFrom = holder && sameQuote(holder.quote, content.quote) ? holder.order : null;

  let quote = content.quote;
  let nextQuoteFrom = quoteFrom;
  if (quote && piece.quote && sameQuote(piece.quote, quote)) {
    quote = { ...quote, comment: quote.comment ?? piece.quote.comment };
  } else if (piece.quote && (!quote || (quoteFrom !== null && piece.order < quoteFrom))) {
    quote = piece.quote;
    nextQuoteFrom = piece.order;
  }
  const block = piecesText(pieces, quote);

  // Files come back in sent order too, ahead of files added since; one removed since stays out.
  const restoredIds = new Set(
    earlier.pieces.flatMap((other) => other.attachments.map((a) => a.id)),
  );
  const inComposer = new Set(content.attachments.map((a) => a.id));
  const placed = new Set<string>();
  const restoredFiles = pieces
    .flatMap((other) => other.attachments)
    .filter((a) => {
      if (placed.has(a.id) || !(inComposer.has(a.id) || piece.attachments.includes(a)))
        return false;
      placed.add(a.id);
      return true;
    });
  const addedFiles = content.attachments.filter((a) => !placed.has(a.id) && !restoredIds.has(a.id));

  return {
    content: {
      draft: [block, rest].filter((part) => part.trim()).join(GAP),
      quote,
      attachments: [...restoredFiles, ...addedFiles],
    },
    restored: { pieces, block, quoteFrom: nextQuoteFrom },
  };
}
