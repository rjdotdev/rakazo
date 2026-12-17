import * as z from "zod";
import { Id } from "../ids.js";

/** The most comments one send carries, and so the most a person queues for a page. */
export const PAGE_COMMENTS_MAX = 64;
export const PAGE_COMMENT_NOTE_MAX_LENGTH = 500;

/**
 * Where an owner's comment points: a range of the page's source, as the page's viewer reported
 * it when the block was picked. The server finds the block again in the current source by range
 * and text, then by quote, and calls the comment lost when neither does.
 */
const PageCommentAnchorSchema = z.strictObject({
  /** The page version the viewer was showing. */
  version: z.number().int().positive(),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  hash: z.string().regex(/^[0-9a-f]{8}$/),
  component: z.string().max(80),
  /** Which of the elements the same range drew, for a block a page repeats. */
  occurrence: z.number().int().min(0),
  /** The picked row, cell or item inside the block, as child positions down from its root. */
  path: z.array(z.number().int().min(0)).max(24).optional(),
  /** The words the person selected. */
  quote: z.string().max(200).optional(),
  /** The section around this block (its kind and place among that kind), for when the block is gone. */
  parent: z
    .strictObject({ component: z.string().max(80), occurrence: z.number().int().min(0) })
    .optional(),
});
type PageCommentAnchor = z.infer<typeof PageCommentAnchorSchema>;

export const PageCommentDraftSchema = z.strictObject({
  id: z.string().min(1).max(64),
  /** Null for a note about the whole page. */
  anchor: PageCommentAnchorSchema.nullable(),
  /** What the block showed, so the bot and the person can tell which one it was. */
  label: z.string().max(120),
  note: z.string().trim().min(1).max(PAGE_COMMENT_NOTE_MAX_LENGTH),
  /** Sent again after the bot answered instead of changing: make the change this time. */
  again: z.literal(true).optional(),
});
export type PageCommentDraft = z.infer<typeof PageCommentDraftSchema>;

export const PageEditInputSchema = z.strictObject({
  pageId: Id,
  /** The version the viewer shows; a send against another version is refused. */
  expectedVersion: z.number().int().positive(),
  comments: z.array(PageCommentDraftSchema).min(1).max(PAGE_COMMENTS_MAX),
  /** Makes a retried request send the comments once. */
  clientNonce: z.string().min(8).max(100),
});
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

/** What the bot reported for one comment: it changed the spot, answered, or could not. */
const PageCommentOutcomeSchema = z.strictObject({
  id: z.string().max(64),
  outcome: z.enum(["changed", "answered", "could-not"]),
  /** The bot's own sentence; empty for a plain change. */
  text: z.string().max(1000),
});
export type PageCommentOutcome = z.infer<typeof PageCommentOutcomeSchema>;

/**
 * `lost` names the comments whose block is gone from the current source; the rest go on.
 * `stale` means the page moved on before the send, so nothing was sent. The last event is
 * `edited` with the new version, `unchanged` with what the bot said instead, or `failed`; the
 * first two say what became of each comment when the bot reported it.
 */
export const PageEditEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("working") }),
  z.strictObject({
    kind: z.literal("lost"),
    ids: z.array(z.string().max(64)).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({ kind: z.literal("stale"), version: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal("edited"),
    version: z.number().int().positive(),
    text: z.string().max(20_000),
    outcomes: z.array(PageCommentOutcomeSchema).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({
    kind: z.literal("unchanged"),
    text: z.string().max(20_000),
    outcomes: z.array(PageCommentOutcomeSchema).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({ kind: z.literal("failed"), message: z.string().max(500) }),
]);
export type PageEditEvent = z.infer<typeof PageEditEventSchema>;

/** A block's box in the viewer frame's own pixels. */
const PageRectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
});
export type PageRect = z.infer<typeof PageRectSchema>;

/** What the frame knows of a comment's anchor; the host adds the version it was showing. */
const PageFrameAnchorSchema = PageCommentAnchorSchema.omit({ version: true });
export type PageFrameAnchor = z.infer<typeof PageFrameAnchorSchema>;

/** The viewer frame's reports in comment mode. The frame is untrusted, so each is checked. */
export const PageFramePickSchema = z.strictObject({
  type: z.literal("rakazo-page:comment-pick"),
  anchor: PageFrameAnchorSchema,
  label: z.string().max(120),
  rect: PageRectSchema,
});
export const PageFrameRectsSchema = z.strictObject({
  type: z.literal("rakazo-page:comment-rects"),
  rects: z.record(z.string().max(64), PageRectSchema.nullable()),
  /** The page's accent as red, green and blue, so the host's controls match it. */
  accent: z
    .tuple([
      z.number().int().min(0).max(255),
      z.number().int().min(0).max(255),
      z.number().int().min(0).max(255),
    ])
    .optional(),
});
/** A tap on a queued comment's numbered badge. */
export const PageFrameBadgeSchema = z.strictObject({
  type: z.literal("rakazo-page:comment-badge"),
  id: z.string().min(1).max(64),
});

/** How the frame draws a tracked block: waiting in the queue, being written, or being changed. */
export type PageTrackedAnchor = PageFrameAnchor & {
  id: string;
  /** The badge number. */
  n: number;
  state: "queued" | "pinned" | "working";
  /** What the block showed, for finding it again when its text was edited a little. */
  label?: string;
};
