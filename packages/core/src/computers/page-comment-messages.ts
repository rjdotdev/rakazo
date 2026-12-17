import type { PageFrameAnchor, PageRect } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX, PageFramePickSchema, PageFrameRectsSchema } from "@rakazo/contracts";

/** A block or words the owner picked in comment mode, as the untrusted frame reports them. */
export function pageCommentPick(
  data: unknown,
): { anchor: PageFrameAnchor; label: string; rect: PageRect } | null {
  const pick = PageFramePickSchema.safeParse(data);
  if (!pick.success) return null;
  const { anchor, label, rect } = pick.data;
  return { anchor, label, rect };
}

/** Where the frame draws each tracked anchor now; null for one it can no longer find. */
export function pageCommentRects(data: unknown): Record<string, PageRect | null> | null {
  const rects = PageFrameRectsSchema.safeParse(data);
  return rects.success && Object.keys(rects.data.rects).length <= PAGE_COMMENTS_MAX
    ? rects.data.rects
    : null;
}

/** Turns the frame's comment mode on or off. */
export function pageCommentMode(on: boolean) {
  return { type: "rakazo-page:comment-mode", on };
}

/** The anchors whose positions the frame reports, now and whenever the page moves or changes. */
export function pageCommentTrack(anchors: readonly (PageFrameAnchor & { id: string })[]) {
  return { type: "rakazo-page:comment-track", anchors };
}

/** A new version of the page for the running frame to draw in place. */
export function pageSwap(code: string, images: Record<string, string>) {
  return { type: "rakazo-page:swap", code, images };
}
