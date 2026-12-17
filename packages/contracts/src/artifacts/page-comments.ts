import * as z from "zod";
import { Id } from "../ids.js";
import { PageVersionNumber } from "./page-collaboration.js";

export const PAGE_COMMENTS_MAX = 64;
export const PAGE_COMMENT_NOTE_MAX_LENGTH = 500;
export const PAGE_COMMENT_QUOTE_MAX = 200;
export const PAGE_COMMENT_LABEL_MAX = 120;

const PageCommentAnchorSchema = z.strictObject({
  version: PageVersionNumber,
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  hash: z.string().regex(/^[0-9a-f]{8}$/),
  component: z.string().max(80),
  occurrence: z.number().int().min(0),
  path: z.array(z.number().int().min(0)).max(24).optional(),
  quote: z.string().max(PAGE_COMMENT_QUOTE_MAX).optional(),
});

const PageCommentDraftSchema = z.strictObject({
  id: z.string().min(1).max(64),
  anchor: PageCommentAnchorSchema,
  label: z.string().max(PAGE_COMMENT_LABEL_MAX),
  note: z.string().trim().min(1).max(PAGE_COMMENT_NOTE_MAX_LENGTH),
});
export type PageCommentDraft = z.infer<typeof PageCommentDraftSchema>;

export function validPageComments(stored: unknown): PageCommentDraft[] {
  if (!Array.isArray(stored)) return [];
  const comments: PageCommentDraft[] = [];
  for (const item of stored) {
    const parsed = PageCommentDraftSchema.safeParse(item);
    if (parsed.success) comments.push(parsed.data);
    if (comments.length === PAGE_COMMENTS_MAX) break;
  }
  return comments;
}

export const PageEditInputSchema = z.strictObject({
  pageId: Id,
  expectedVersion: PageVersionNumber,
  comments: z.array(PageCommentDraftSchema).min(1).max(PAGE_COMMENTS_MAX),
  clientNonce: z.string().min(8).max(100),
});
export type PageEditInput = z.infer<typeof PageEditInputSchema>;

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
        target: PageCommentAnchorSchema.pick({ occurrence: true, path: true, quote: true })
          .extend({ label: PageCommentDraftSchema.shape.label })
          .optional(),
      }),
    )
    .max(PAGE_COMMENTS_MAX),
  saved: PageVersionNumber.optional(),
});
export type PageEditScope = z.infer<typeof PageEditScopeSchema>;

export const PageEditEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("working") }),
  z.strictObject({
    kind: z.literal("lost"),
    ids: z.array(z.string().max(64)).max(PAGE_COMMENTS_MAX),
  }),
  z.strictObject({ kind: z.literal("stale"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("edited"), version: PageVersionNumber }),
  z.strictObject({ kind: z.literal("unchanged") }),
  z.strictObject({ kind: z.literal("failed"), message: z.string().max(500) }),
]);
export type PageEditEvent = z.infer<typeof PageEditEventSchema>;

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
  accent: z
    .tuple([
      z.number().int().min(0).max(255),
      z.number().int().min(0).max(255),
      z.number().int().min(0).max(255),
    ])
    .optional(),
});
export type PageTrackedAnchor = PageFrameAnchor & {
  id: string;
  n: number;
  state: "queued" | "pinned" | "working";
  label?: string;
};
