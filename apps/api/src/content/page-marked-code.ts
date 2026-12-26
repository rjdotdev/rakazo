import { setImmediate } from "node:timers/promises";
import type { PageMark } from "@rakazo/contracts";
import { pageViewerCode } from "@rakazo/page-kit/compile";
import { markPageSource } from "@rakazo/page-kit/page-marks";

type MarkedCode = { code: string; marks: PageMark[] };
type Kept = { made: Promise<MarkedCode | undefined>; size: number };

/** How much of all versions together stays in memory, in characters. */
const KEPT_MAX = 16_000_000;
/** What one mark takes in memory next to the code, roughly. */
const MARK_SIZE = 200;

/** By version, the one opened last at the end. */
const kept = new Map<string, Kept>();
let keptSize = 0;
let last: Promise<unknown> = Promise.resolve();

/**
 * A version's code with every element's place in the source on it, so its owner can comment on any
 * block, and those places. Undefined when it has nothing to mark; the page then opens without
 * comments. A version never changes, so this is made once and kept while there is room.
 */
export function markedPageCode(version: { id: string; source: string }) {
  const known = kept.get(version.id);
  if (known) {
    kept.delete(version.id);
    kept.set(version.id, known);
    return known.made;
  }
  // Large pages take a while and share one thread with every request, so versions are made one
  // after the other, with room for other requests between the steps.
  const made = last.then(() => make(version.source));
  last = Promise.allSettled([made]);
  const entry: Kept = { made, size: 0 };
  kept.set(version.id, entry);
  made.then(
    (marked) => {
      if (kept.get(version.id) !== entry) return;
      entry.size = marked ? marked.code.length + marked.marks.length * MARK_SIZE : 0;
      keptSize += entry.size;
      for (const [id, { size }] of kept) {
        if (keptSize <= KEPT_MAX) break;
        kept.delete(id);
        keptSize -= size;
      }
    },
    () => kept.delete(version.id),
  );
  return made;
}

async function make(source: string): Promise<MarkedCode | undefined> {
  const marked = await markPageSource(source, () => setImmediate());
  if (!marked) return undefined;
  await setImmediate();
  return { code: pageViewerCode(marked.source), marks: marked.marks };
}
