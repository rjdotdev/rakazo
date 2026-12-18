import { pageSwap } from "@rakazo/core";
import { useEffect, useMemo, useRef } from "react";

/** A version newer than the one the document booted with, drawn into the running frame. */
export type FrameSwap = {
  code: string;
  images: Record<string, string>;
  /** Which version this is: drawn again only when it changes, even to code drawn before. */
  revision: unknown;
};

/**
 * The host's half of drawing a newer version in place, the same for every app: the frame is sent
 * the version whenever it changes and whenever a document has just drawn.
 */
export function usePageFrame(swap?: FrameSwap | null) {
  const latest = useRef(swap);
  latest.current = swap;
  const answerFrame = useRef<((message: object) => void) | null>(null);
  const drawn = useRef<string | null>(null);
  const revision = swap?.revision;
  useEffect(() => {
    const next = latest.current;
    if (revision !== undefined && next) answerFrame.current?.(pageSwap(next.code, next.images));
  }, [revision]);
  // Stable, so a frame's message handler built on it is too.
  return useMemo(
    () => ({
      /** Keeps the way to answer the frame, from any message it sends. */
      remember: (answer: (message: object) => void) => {
        answerFrame.current = answer;
      },
      /** A document that just drew starts from its own version, so it is sent a newer one. */
      drew: (document: string, answer: (message: object) => void) => {
        if (drawn.current === document) return;
        drawn.current = document;
        const next = latest.current;
        if (next) answer(pageSwap(next.code, next.images));
      },
    }),
    [],
  );
}
