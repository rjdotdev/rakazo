import type { PageFrameAnchor, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
  PAGE_COMMENTS_MAX,
  PageFrameBadgeSchema,
  PageFramePickSchema,
  PageFrameRectsSchema,
} from "@rakazo/contracts";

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
export function pageCommentRects(
  data: unknown,
): { rects: Record<string, PageRect | null>; accent?: [number, number, number] } | null {
  const reported = PageFrameRectsSchema.safeParse(data);
  return reported.success && Object.keys(reported.data.rects).length <= PAGE_COMMENTS_MAX
    ? { rects: reported.data.rects, accent: reported.data.accent }
    : null;
}

/** The comment whose numbered badge the person tapped in the frame. */
export function pageCommentBadge(data: unknown): string | null {
  const badge = PageFrameBadgeSchema.safeParse(data);
  return badge.success ? badge.data.id : null;
}

/** Turns the frame's comment mode on or off. */
export function pageCommentMode(on: boolean) {
  return { type: "rakazo-page:comment-mode", on };
}

/** The anchors the frame draws and reports the positions of, now and as the page moves or changes. */
export function pageCommentTrack(anchors: readonly PageTrackedAnchor[]) {
  return { type: "rakazo-page:comment-track", anchors };
}

/** A new version of the page for the running frame to draw in place. */
export function pageSwap(code: string, images: Record<string, string>) {
  return { type: "rakazo-page:swap", code, images };
}
