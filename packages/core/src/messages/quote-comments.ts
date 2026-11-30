import type { MessageBlock } from "@rakazo/contracts";
import { EXTRA_REPLY_QUOTES_MAX, REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";

/**
 * A reply's comments on its quotes: `first` is the one on the first quote, `extras` follow the
 * further quotes in order (undefined where a quote has none).
 *
 * The comments are the person's own words, so they are stored inside the message's sealed blocks
 * (on its text block), never in the plaintext reply-quote columns beside it.
 */
export interface QuoteComments {
  first?: string;
  extras?: ReadonlyArray<string | null | undefined>;
}

/** A comment as saved and shown: trimmed, nothing when blank, capped without splitting a pair. */
export function normalizeQuoteComment(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const capped = text.slice(0, REPLY_QUOTE_COMMENT_MAX_LENGTH);
  return /[\uD800-\uDBFF]$/u.test(capped) ? capped.slice(0, -1) : capped;
}

type StoredBlock = { kind?: unknown; text?: unknown; quoteComments?: unknown };

function carrierIndex(blocks: readonly unknown[]): number {
  return blocks.findIndex(
    (block) =>
      !!block &&
      typeof block === "object" &&
      (block as StoredBlock).kind === "text" &&
      Array.isArray((block as StoredBlock).quoteComments),
  );
}

/** The comments a message's stored blocks carry; whatever is malformed reads as no comment. */
export function quoteCommentsOf(blocks: unknown): {
  first: string | undefined;
  extras: Array<string | undefined>;
} {
  const list = Array.isArray(blocks) ? blocks : [];
  const at = carrierIndex(list);
  const stored = at === -1 ? [] : ((list[at] as StoredBlock).quoteComments as unknown[]);
  const [first, ...extras] = stored.map(normalizeQuoteComment);
  while (extras.length && extras.at(-1) === undefined) extras.pop();
  return { first, extras };
}

/**
 * The blocks with these comments on their text block, replacing any already there. A reply with
 * no text of its own gets an empty text block to carry them. Nothing is added when no quote has
 * a comment.
 */
export function withQuoteComments(
  blocks: readonly MessageBlock[],
  comments: QuoteComments,
): MessageBlock[] {
  const slots = [comments.first, ...(comments.extras ?? [])].map(normalizeQuoteComment);
  while (slots.length && slots.at(-1) === undefined) slots.pop();
  const bare = blocks.map((block) => stripCarrier(block));
  if (slots.length === 0) return bare;
  const quoteComments = slots.map((slot) => slot ?? null);
  const at = bare.findIndex((block) => block.kind === "text");
  if (at === -1) return [{ kind: "text", text: "", quoteComments }, ...bare];
  return bare.map((block, index) => (index === at ? { ...block, quoteComments } : block));
}

function stripCarrier(block: MessageBlock): MessageBlock {
  if (block.kind !== "text" || block.quoteComments === undefined) return block;
  const { quoteComments: _comments, ...rest } = block;
  return rest;
}

/**
 * The blocks as clients and prompts read them, without the comment carrier: the field is
 * dropped, and a text block that held nothing but the carrier goes with it.
 */
export function withoutQuoteComments<T extends { kind: string }>(blocks: readonly T[]): T[] {
  return blocks.flatMap((block) => {
    const carrier = block as unknown as StoredBlock;
    if (block.kind !== "text" || !Array.isArray(carrier.quoteComments)) return [block];
    if (typeof carrier.text === "string" && carrier.text.trim() === "") return [];
    const { quoteComments: _comments, ...rest } = block as T & { quoteComments?: unknown };
    return [rest as unknown as T];
  });
}

/**
 * Stored blocks with their comment carrier made safe: every comment trimmed and capped, blank
 * ones dropped, and no more than the quotes a reply can hold. A carrier with nothing left in it
 * is removed, and blocks with no carrier come back as they were.
 */
export function cleanedQuoteComments(blocks: readonly unknown[]): unknown[] {
  const at = carrierIndex(blocks);
  if (at === -1) return [...blocks];
  const { first, extras } = quoteCommentsOf(blocks);
  const slots = [first, ...extras].slice(0, 1 + EXTRA_REPLY_QUOTES_MAX);
  while (slots.length && slots.at(-1) === undefined) slots.pop();
  const { quoteComments: _comments, ...rest } = blocks[at] as StoredBlock & Record<string, unknown>;
  const rewritten = slots.length
    ? { ...rest, quoteComments: slots.map((slot) => slot ?? null) }
    : rest;
  return blocks.map((block, index) => (index === at ? rewritten : block));
}
