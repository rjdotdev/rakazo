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
 * the version whenever it changes and whenever a document has just booted, even one that boots
 * the same document again.
 */
export function usePageFrame(swap?: FrameSwap | null) {
  const latest = useRef(swap);
  latest.current = swap;
  const answerFrame = useRef<((message: object) => void) | null>(null);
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
      /** A document that just booted starts from its own version, so it is sent a newer one. */
      booted: (answer: (message: object) => void) => {
        const next = latest.current;
        if (next) answer(pageSwap(next.code, next.images));
      },
    }),
    [],
  );
}
