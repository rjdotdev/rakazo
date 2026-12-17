import type { PageFrameAnchor, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
  pageCommentBadge,
  pageCommentMode,
  pageCommentPick,
  pageCommentRects,
  pageCommentTrack,
  pageSwap,
} from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef } from "react";

/** What a host asks of its page frame for the owner's comment mode, and takes back from it. */
export type FrameComments = {
  on: boolean;
  anchors: readonly PageTrackedAnchor[];
  onPick: (pick: { anchor: PageFrameAnchor; label: string; rect: PageRect }) => void;
  onRects: (rects: Record<string, PageRect | null>, accent?: [number, number, number]) => void;
  /** The person tapped a queued comment's badge in the frame. */
  onBadge: (id: string) => void;
  /** A version newer than the one the document booted with, drawn into the running frame. */
  swap: { code: string; images: Record<string, string> } | null;
};

/**
 * The host's half of the comment protocol with a page frame, the same for every app: it tells the
 * frame the mode, the anchors to track and a newer version to draw in place, again whenever any
 * changes and whenever a document has just drawn; and it takes the frame's picks and positions.
 * The frame is untrusted: only picks made in comment mode and checked shapes get through.
 */
export function usePageFrameComments(comments: FrameComments | undefined) {
  const latest = useRef(comments);
  latest.current = comments;
  const answerFrame = useRef<((message: object) => void) | null>(null);
  const drawn = useRef<string | null>(null);
  const post = useCallback((message: object) => answerFrame.current?.(message), []);
  const on = comments?.on ?? false;
  const anchors = comments?.anchors;
  const swapCode = comments?.swap?.code;
  useEffect(() => post(pageCommentMode(on)), [post, on]);
  useEffect(() => post(pageCommentTrack(anchors ?? [])), [post, anchors]);
  useEffect(() => {
    const swap = latest.current?.swap;
    if (swapCode !== undefined && swap) post(pageSwap(swap.code, swap.images));
  }, [post, swapCode]);
  // Stable, so a frame's message handler built on it is too.
  return useMemo(
    () => ({
      /** Keeps the way to answer the frame, from any message it sends. */
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      /** A document that just drew starts with nothing of this page's comment state. */
      drew: (document: string, answer: (message: object) => void) => {
        const now = latest.current;
        if (drawn.current === document || !now) return;
        drawn.current = document;
        answer(pageCommentMode(now.on));
        answer(pageCommentTrack(now.anchors));
        if (now.swap) answer(pageSwap(now.swap.code, now.swap.images));
      },
      /** Takes a pick or positions the frame reported; false for any other message. */
      take: (data: unknown, interactive: boolean) => {
        const now = latest.current;
        if (!interactive || !now) return false;
        const pick = now.on ? pageCommentPick(data) : null;
        if (pick) {
          now.onPick(pick);
          return true;
        }
        const badge = now.on ? pageCommentBadge(data) : null;
        if (badge) {
          now.onBadge(badge);
          return true;
        }
        const reported = pageCommentRects(data);
        if (reported) now.onRects(reported.rects, reported.accent);
        return reported !== null;
      },
    }),
    [],
  );
}
