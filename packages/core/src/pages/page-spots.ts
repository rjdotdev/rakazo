import type { PageSpot } from "@rakazo/contracts";
import { PAGE_CHANGED_MAX } from "@rakazo/contracts";
import type { PagePick } from "./page-comments.js";

/** An element of a page's source: where it is, a fingerprint of its text, and its tag. */
export type PageMark = Pick<PageSpot, "start" | "end" | "hash"> & { name: string };

const MARK = /["']?data-rk(?:-title|-summary)?["']?: "(\d+):(\d+):([0-9a-f]{8}):([\w.$]+)"/g;

/** The marks in a page's viewer code, in source order; none in code compiled without them. */
export function pageMarks(code: string): PageMark[] {
  return [...code.matchAll(MARK)]
    .map(([, start, end, hash, name]) => ({
      start: Number(start),
      end: Number(end),
      hash: hash!,
      name: name!,
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

/**
 * The place a comment means in the page as it is now: the same range with the same text, else the
 * only one with that text. A comment that finds none, or cannot tell between several, is lost and
 * never moves to another block.
 */
export function findPageSpot<T extends Pick<PageMark, "start" | "end" | "hash">>(
  marks: readonly T[],
  spot: Pick<PageSpot, "start" | "end" | "hash">,
): T | undefined {
  const same = marks.filter((mark) => mark.hash === spot.hash);
  return (
    same.find((mark) => mark.start === spot.start && mark.end === spot.end) ??
    (same.length === 1 ? same[0] : undefined)
  );
}

/** Two picks of the same place are one comment. */
export function pagePickKey({ spot, path, words }: PagePick): string {
  return JSON.stringify([
    spot.start,
    spot.end,
    spot.hash,
    spot.repeat ?? 0,
    path ?? [],
    words ? spot.text : "",
  ]);
}

type Range = Pick<PageMark, "start" | "end">;
const holds = (outer: Range, inner: Range) => outer.start <= inner.start && outer.end >= inner.end;

/** Each mark's place in the tree of elements, as the child numbers leading to it. */
function markPaths(marks: readonly PageMark[]): Map<string, PageMark> {
  const paths = new Map<string, PageMark>();
  const open: { mark: PageMark; path: string; children: number }[] = [];
  let roots = 0;
  for (const mark of marks) {
    while (open.length && !holds(open.at(-1)!.mark, mark)) open.pop();
    const parent = open.at(-1);
    const path = parent ? `${parent.path}.${parent.children++}` : String(roots++);
    paths.set(path, mark);
    open.push({ mark, path, children: 0 });
  }
  return paths;
}

/**
 * What to outline in a new version: the commented blocks, wherever they stand now, and the
 * innermost blocks with new text that are neither inside nor around one of those.
 */
export function changedPageMarks(
  before: readonly PageMark[],
  after: readonly PageMark[],
  commented: readonly Range[] = [],
): PageMark[] {
  const now = markPaths(after);
  const spots: PageMark[] = [];
  for (const [path, mark] of markPaths(before)) {
    if (!commented.some((spot) => spot.start === mark.start && spot.end === mark.end)) continue;
    const moved = now.get(path);
    if (moved) spots.push(moved);
  }
  const known = new Set(before.map((mark) => mark.hash));
  const fresh = after.filter((mark) => !known.has(mark.hash));
  const inner = fresh.filter(
    (mark, index) =>
      !(fresh[index + 1] && holds(mark, fresh[index + 1]!)) &&
      !spots.some((spot) => holds(spot, mark) || holds(mark, spot)),
  );
  return [...spots, ...inner].slice(0, PAGE_CHANGED_MAX);
}
