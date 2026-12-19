import * as z from "zod";
import { Id } from "../ids.js";
import { PageAskInputSchema, PageTurnEvents } from "./page-abilities.js";
import { PageVersionNumber } from "./page-collaboration.js";

export const PAGE_COMMENTS_MAX = 64;
export const PAGE_COMMENT_NOTE_MAX_LENGTH = 500;

const offset = z.number().int().nonnegative();
const range = { start: offset, end: offset };
const PageCommentAnchorSchema = z.strictObject({
  version: PageVersionNumber,
  ...range,
  hash: z.string().regex(/^[0-9a-f]{8}$/),
  component: z.string().max(80),
  occurrence: offset,
  path: z.array(offset).max(24).optional(),
  quote: z.string().max(200).optional(),
});

const PageCommentDraftSchema = z.strictObject({
  id: z.string().min(1).max(64),
  anchor: PageCommentAnchorSchema,
  label: z.string().max(120),
  note: z.string().trim().min(1).max(PAGE_COMMENT_NOTE_MAX_LENGTH),
});
const QueuedCommentSchema = PageCommentDraftSchema.extend({
  attempt: z
    .strictObject({ nonce: PageAskInputSchema.shape.clientNonce, version: PageVersionNumber })
    .optional(),
});
export type PageCommentDraft = z.infer<typeof QueuedCommentSchema>;

export function validPageComments(stored: unknown): PageCommentDraft[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .flatMap((item) => {
      const parsed = QueuedCommentSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, PAGE_COMMENTS_MAX);
}

export const PageEditInputSchema = z.strictObject({
  pageId: Id,
  expectedVersion: PageVersionNumber,
  comments: z.array(PageCommentDraftSchema).min(1).max(PAGE_COMMENTS_MAX),
  clientNonce: PageAskInputSchema.shape.clientNonce,
});
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

export const PageEditScopeSchema = z.strictObject({
  pageId: Id,
  version: PageVersionNumber,
  spots: z
    .array(
      z.strictObject({
        n: z.number().int().positive(),
        ...range,
      }),
    )
    .max(PAGE_COMMENTS_MAX),
  saved: PageVersionNumber.optional(),
});
export type PageEditScope = z.infer<typeof PageEditScopeSchema>;

export const PageEditEventSchema = z.discriminatedUnion("kind", [
  ...PageTurnEvents,
  z.strictObject({
    kind: z.literal("lost"),
    ids: z.array(z.string().max(64)).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({ kind: z.literal("stale"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("edited"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("unchanged") }),
]);
export type PageEditEvent = z.infer<typeof PageEditEventSchema>;

const channel = z.number().int().min(0).max(255);
const PageRectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
});
export type PageRect = z.infer<typeof PageRectSchema>;

const PageFrameAnchorSchema = PageCommentAnchorSchema.omit({ version: true });
export type PageFrameAnchor = z.infer<typeof PageFrameAnchorSchema>;

export const PageFramePickSchema = z.strictObject({
  type: z.literal("rakazo-page:comment-pick"),
  anchor: PageFrameAnchorSchema,
  label: PageCommentDraftSchema.shape.label,
  rect: PageRectSchema,
});
export type PageFramePick = Omit<z.infer<typeof PageFramePickSchema>, "type">;
export const PageFrameRectsSchema = z.strictObject({
  type: z.literal("rakazo-page:comment-rects"),
  rects: z.record(z.string().max(64), PageRectSchema.nullable()),
  accent: z.tuple([channel, channel, channel]).optional(),
});
export type PageTrackedAnchor = PageFrameAnchor & {
  id: string;
  n: number;
  state: "queued" | "pinned" | "working";
};
