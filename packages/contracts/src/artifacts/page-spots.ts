import * as z from "zod";
import { Id } from "../ids.js";

/** How many comments on one page go with one message. */
export const PAGE_COMMENTS_MAX = 64;
/** How much of a picked block's text names it. */
const PAGE_SPOT_TEXT_MAX_LENGTH = 200;
/** How many blocks of a new version are outlined. */
export const PAGE_CHANGED_MAX = 40;

const Offset = z.number().int().min(0);
const Fingerprint = z.string().regex(/^[0-9a-f]{8}$/);

/** An element of a page's source: where it is, a fingerprint of its text, and its tag. */
export const PageMarkSchema = z.object({
  start: Offset,
  end: Offset,
  hash: Fingerprint,
  name: z.string(),
  /** Fingerprints of what the list entries that draw its copies say, when the source lists them. */
  copies: z.array(Fingerprint).optional(),
});
export type PageMark = z.infer<typeof PageMarkSchema>;

/**
 * A commented place in a page's source: where it is, a fingerprint of its text that finds it again
 * after the page moved, and what the reader saw there.
 */
export const PageSpotSchema = z.strictObject({
  start: Offset,
  end: Offset,
  hash: Fingerprint,
  /** Which copy was picked, from 0, when the source draws this block several times. */
  repeat: Offset.max(9_999).optional(),
  /** A fingerprint of what the list entry that draws the picked copy says. */
  copy: Fingerprint.optional(),
  text: z.string().max(PAGE_SPOT_TEXT_MAX_LENGTH),
});
export type PageSpot = z.infer<typeof PageSpotSchema>;

/** Comments on a page that go with a message; what they say is in the message's text. */
export const PageEditInputSchema = z.strictObject({
  pageId: Id,
  spots: z.array(PageSpotSchema).min(1).max(PAGE_COMMENTS_MAX),
});
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

/** The only places the turn this message starts may change, in the version it names. */
export const PageEditBlock = PageEditInputSchema.extend({
  kind: z.literal("page_edit"),
  version: z.number().int().positive(),
});
export type PageEditBlock = z.infer<typeof PageEditBlock>;
