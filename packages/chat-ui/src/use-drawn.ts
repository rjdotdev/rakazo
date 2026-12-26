import { useEffect, useState } from "react";

const DRAWING_MS = 700;
const drawnMessages = new Set<string>();

/**
 * How much of a spending card's ring and total shows, from 0 to 1. A message's card draws itself
 * the first time it is seen, not when it scrolls back into view. Any new month draws itself.
 */
export function useDrawn(month: number, still: boolean, messageId?: string): number {
  const [drawn, setDrawn] = useState({
    month,
    part: !messageId || drawnMessages.has(messageId) ? 1 : 0,
  });
  const part = still ? 1 : drawn.month === month ? drawn.part : 0;
  const drawing = part < 1;
  useEffect(() => {
    if (!drawing) return;
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const left = Math.max(0, 1 - (now - start) / DRAWING_MS);
      setDrawn({ month, part: 1 - left ** 3 });
      if (left > 0) frame = requestAnimationFrame(step);
      else if (messageId) drawnMessages.add(messageId);
    };
    let frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [drawing, month, messageId]);
  return part;
}
