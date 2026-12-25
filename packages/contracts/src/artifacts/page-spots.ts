import * as z from "zod";
import { Id } from "../ids.js";

/** How many comments on one page go with one message. */
export const PAGE_COMMENTS_MAX = 64;
/** How much of a picked block's text names it. */
export const PAGE_SPOT_TEXT_MAX_LENGTH = 200;
/** How many blocks of a new version are outlined. */
export const PAGE_CHANGED_MAX = 40;

const Offset = z.number().int().min(0);

/**
 * A commented place in a page's source: where it is, a fingerprint of its text that finds it again
 * after the page moved, and what the reader saw there.
 */
export const PageSpotSchema = z.strictObject({
  start: Offset,
  end: Offset,
  hash: z.string().regex(/^[0-9a-f]{8}$/),
  /** Which copy was picked, from 0, when the source draws this block several times. */
  repeat: Offset.max(9_999).optional(),
  text: z.string().max(PAGE_SPOT_TEXT_MAX_LENGTH),
});
export type PageSpot = z.infer<typeof PageSpotSchema>;

const PageEditSchema = z.strictObject({
  pageId: Id,
  version: z.number().int().positive(),
  spots: z.array(PageSpotSchema).min(1).max(PAGE_COMMENTS_MAX),
});

/** Comments on a page that go with a message; what they say is in the message's text. */
export const PageEditInputSchema = PageEditSchema;
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

/** The only places the turn this message starts may change, in the version it names. */
export const PageEditBlock = PageEditSchema.extend({ kind: z.literal("page_edit") });
export type PageEditBlock = z.infer<typeof PageEditBlock>;
