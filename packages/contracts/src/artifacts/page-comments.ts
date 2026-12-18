import * as z from "zod";
import { Id } from "../ids.js";
import { PageVersionNumber } from "./page-collaboration.js";

/** The most comments one send carries, and so the most a person queues for a page. */
export const PAGE_COMMENTS_MAX = 64;
export const PAGE_COMMENT_NOTE_MAX_LENGTH = 500;

/**
 * Where an owner's comment points: a range of the page's source, as the page's viewer reported
 * it when the block was picked. The server finds the block again in the current source by its
 * range and text, else by the same text, and calls the comment lost when none
 * names one block.
 */
const PageCommentAnchorSchema = z.strictObject({
  /** The page version the viewer was showing. */
  version: PageVersionNumber,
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
});

const PageCommentDraftSchema = z.strictObject({
  id: z.string().min(1).max(64),
  anchor: PageCommentAnchorSchema,
  /** What the block showed, so the bot and the person can tell which one it was. */
  label: z.string().max(120),
  note: z.string().trim().min(1).max(PAGE_COMMENT_NOTE_MAX_LENGTH),
});
export type PageCommentDraft = z.infer<typeof PageCommentDraftSchema>;

/** The valid comments of a stored queue, so one unreadable note never takes the rest with it. */
export function validPageComments(stored: unknown): PageCommentDraft[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .flatMap((item) => {
      const parsed = PageCommentDraftSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, PAGE_COMMENTS_MAX);
}

export const PageEditInputSchema = z.strictObject({
  pageId: Id,
  /** The version the viewer shows; a send against another version is refused. */
  expectedVersion: PageVersionNumber,
  comments: z.array(PageCommentDraftSchema).min(1).max(PAGE_COMMENTS_MAX),
  /** Makes a retried request send the comments once. */
  clientNonce: z.string().min(8).max(100),
});
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

/**
 * What a turn that answers owner comments may change in the page: the version it was sent
 * against and the source ranges of the commented blocks, numbered as in the request. The server
 * keeps it on the turn's run, which is the only way a save is credited to the comments. `saved`
 * is the version that run committed.
 */
export const PageEditScopeSchema = z.strictObject({
  pageId: Id,
  version: PageVersionNumber,
  spots: z
    .array(
      z.strictObject({
        n: z.number().int().positive(),
        component: z.string().max(80),
        start: z.number().int().min(0),
        end: z.number().int().min(0),
        note: z.string().max(PAGE_COMMENT_NOTE_MAX_LENGTH),
        /** What the person selected, and what the picked block or row showed: context to read. */
        quote: z.string().max(200).optional(),
        label: z.string().max(120).optional(),
      }),
    )
    .max(PAGE_COMMENTS_MAX),
  saved: PageVersionNumber.optional(),
});
export type PageEditScope = z.infer<typeof PageEditScopeSchema>;

/**
 * `lost` names the comments whose block is gone from the current source; the rest go on.
 * `stale` means the page moved on before the send, so nothing was sent. The last event is
 * `edited` with the version this turn saved, `unchanged` when the bot answered in the chat
 * instead, or `failed`.
 */
export const PageEditEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("working") }),
  z.strictObject({
    kind: z.literal("lost"),
    ids: z.array(z.string().max(64)).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({ kind: z.literal("stale"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("edited"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("unchanged") }),
  z.strictObject({
    kind: z.literal("failed"),
    message: z.string().max(500),
    stillWorking: z.literal(true).optional(),
  }),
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
/** How the frame draws a tracked block: waiting in the queue, being written, or being changed. */
export type PageTrackedAnchor = PageFrameAnchor & {
  id: string;
  /** The badge number. */
  n: number;
  state: "queued" | "pinned" | "working";
  /** What the picked row showed, so a row that moved is followed. */
  label?: string;
};
