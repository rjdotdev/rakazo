import type { PageFrameAnchor, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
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
};

/** Whether a version's code stamps its blocks with their source range, which a comment points at. */
export const stampsBlocks = (code: string) => code.includes(`'data-rk': "`);

/** A version newer than the one the document booted with, drawn into the running frame. */
export type FrameSwap = {
  code: string;
  images: Record<string, string>;
  /** Which version this is: drawn again only when it changes, even to code drawn before. */
  revision: unknown;
};

/**
 * The host's half of the comment protocol with a page frame, the same for every app: it tells the
 * frame the mode, the anchors to track and a newer version to draw in place, again whenever any
 * changes and whenever a document has just booted, even one that boots the same document again;
 * and it takes the frame's picks and positions. The frame is untrusted: only picks made in comment
 * mode and checked shapes get through.
 */
export function usePageFrame(comments: FrameComments | undefined, swap?: FrameSwap | null) {
  const latest = useRef({ comments, swap });
  latest.current = { comments, swap };
  const answerFrame = useRef<((message: object) => void) | null>(null);
  const post = useCallback((message: object) => {
    answerFrame.current?.(message);
  }, []);
  const on = comments?.on ?? false;
  const anchors = comments?.anchors;
  const swapRevision = swap?.revision;
  useEffect(() => post(pageCommentMode(on)), [post, on]);
  useEffect(() => post(pageCommentTrack(anchors ?? [])), [post, anchors]);
  useEffect(() => {
    const next = latest.current.swap;
    if (swapRevision !== undefined && next) post(pageSwap(next.code, next.images));
  }, [post, swapRevision]);
  // Stable, so a frame's message handler built on it is too.
  return useMemo(
    () => ({
      /** Keeps the way to answer the frame, from any message it sends. */
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      /** A document that just booted starts with nothing of this page's comment state or version. */
      booted: (answer: (message: object) => void) => {
        const { comments: now, swap: newer } = latest.current;
        if (now) {
          answer(pageCommentMode(now.on));
          answer(pageCommentTrack(now.anchors));
        }
        if (newer) answer(pageSwap(newer.code, newer.images));
      },
      /** Takes a pick or positions the frame reported; false for any other message. */
      take: (data: unknown, interactive: boolean) => {
        const now = latest.current.comments;
        if (!interactive || !now) return false;
        const pick = now.on ? pageCommentPick(data) : null;
        if (pick) {
          now.onPick(pick);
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
