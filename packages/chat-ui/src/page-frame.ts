import type { PageFramePick, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
  pageCommentMode,
  pageCommentPick,
  pageCommentRects,
  pageCommentTrack,
  pageSwap,
} from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef } from "react";

export type FrameComments = {
  on: boolean;
  anchors: readonly PageTrackedAnchor[];
  onPick: (pick: PageFramePick) => void;
  onRects: (rects: Record<string, PageRect | null>) => void;
};

export const stampsBlocks = (code: string) => code.includes(`'data-rk': "`);

export type FrameSwap = {
  code: string;
  images: Record<string, string>;
  revision: unknown;
};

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
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      booted: (answer: (message: object) => void) => {
        const { comments: now, swap: newer } = latest.current;
        if (now) {
          answer(pageCommentMode(now.on));
          answer(pageCommentTrack(now.anchors));
        }
        if (newer) answer(pageSwap(newer.code, newer.images));
      },
      take: (data: unknown, interactive: boolean) => {
        const now = latest.current.comments;
        if (!interactive || !now) return false;
        const pick = now.on ? pageCommentPick(data) : null;
        if (pick) {
          now.onPick(pick);
          return true;
        }
        const reported = pageCommentRects(data);
        if (reported) now.onRects(reported.rects);
        return reported !== null;
      },
    }),
    [],
  );
}
