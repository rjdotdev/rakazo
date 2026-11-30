import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";

/** The comment on a quote as it is sent: trimmed, capped, and absent when empty. */
export function cleanQuoteComment(comment: string | null | undefined): string | undefined {
  const clean = comment?.trim().slice(0, REPLY_QUOTE_COMMENT_MAX_LENGTH).trim();
  return clean || undefined;
}
