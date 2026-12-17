import type { PageDetail, PageFramePick, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
  pageActionState,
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
  onRects: (rects: Record<string, PageRect | null>, accent?: [number, number, number]) => void;
};

export type FrameSwap = {
  code: string;
  images: Record<string, string>;
  revision: unknown;
};

export function usePageFrameComments(
  comments: FrameComments | undefined,
  swap?: FrameSwap | null,
  outcomes?: PageDetail["actionOutcomes"],
) {
  const latest = useRef({ comments, swap, outcomes });
  latest.current = { comments, swap, outcomes };
  const answerFrame = useRef<((message: object) => void) | null>(null);
  const drawn = useRef<string | object | null>(null);
  const post = useCallback((message: object) => {
    answerFrame.current?.(message);
  }, []);
  const on = comments?.on ?? false;
  const anchors = comments?.anchors;
  const swapRevision = swap?.revision;
  const reported = useRef(new Map<string, string>());
  const reportActions = useCallback((answer: (message: object) => void) => {
    for (const { actionId, operationId, state, message } of latest.current.outcomes ?? []) {
      const key = `${operationId}:${state}`;
      if (reported.current.get(actionId) === key) continue;
      reported.current.set(actionId, key);
      answer(pageActionState("action", actionId, state, message));
    }
  }, []);
  useEffect(() => post(pageCommentMode(on)), [post, on]);
  useEffect(() => post(pageCommentTrack(anchors ?? [])), [post, anchors]);
  useEffect(() => {
    const next = latest.current.swap;
    if (swapRevision === undefined || !next) return;
    post(pageSwap(next.code, next.images));
    reported.current.clear();
  }, [post, swapRevision]);
  useEffect(() => {
    if (answerFrame.current && outcomes) reportActions(answerFrame.current);
  }, [outcomes, swapRevision, reportActions]);
  return useMemo(
    () => ({
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      drew: (frame: string | object, answer: (message: object) => void) => {
        const { comments: now, swap: newer } = latest.current;
        if (drawn.current === frame) return;
        drawn.current = frame;
        if (now) {
          answer(pageCommentMode(now.on));
          answer(pageCommentTrack(now.anchors));
        }
        if (newer) answer(pageSwap(newer.code, newer.images));
        reported.current.clear();
        reportActions(answer);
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
        if (reported) now.onRects(reported.rects, reported.accent);
        return reported !== null;
      },
    }),
    [reportActions],
  );
}
