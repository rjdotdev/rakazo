import type { PageFramePick, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX, PageFramePickSchema, PageFrameRectsSchema } from "@rakazo/contracts";

export function pageCommentPick(data: unknown): PageFramePick | null {
  const pick = PageFramePickSchema.safeParse(data);
  if (!pick.success) return null;
  const { anchor, label, rect } = pick.data;
  return { anchor, label, rect };
}

export function pageCommentRects(
  data: unknown,
): { rects: Record<string, PageRect | null>; accent?: [number, number, number] } | null {
  const reported = PageFrameRectsSchema.safeParse(data);
  return reported.success && Object.keys(reported.data.rects).length <= PAGE_COMMENTS_MAX
    ? { rects: reported.data.rects, accent: reported.data.accent }
    : null;
}

export function pageCommentMode(on: boolean) {
  return { type: "rakazo-page:comment-mode", on };
}

export function pageCommentTrack(anchors: readonly PageTrackedAnchor[]) {
  return { type: "rakazo-page:comment-track", anchors };
}

export function pageSwap(code: string, images: Record<string, string>) {
  return { type: "rakazo-page:swap", code, images };
}
