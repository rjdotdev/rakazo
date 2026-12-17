import type { PageDetail, PageFrameAnchor, PageRect, PageTrackedAnchor } from "@rakazo/contracts";
import {
  pageActionState,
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
 * changes and whenever a document has just drawn; and it takes the frame's picks and positions.
 * The frame is untrusted: only picks made in comment mode and checked shapes get through.
 */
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
  // Stable, so a frame's message handler built on it is too.
  return useMemo(
    () => ({
      /** Keeps the way to answer the frame, from any message it sends. */
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      /** A document that just drew starts with nothing of this page's comment state. */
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
    [reportActions],
  );
}
