import type { PageMark, PageSpot } from "@rakazo/contracts";
import { PAGE_CHANGED_MAX } from "@rakazo/contracts";
import type { PagePick } from "./page-comments.js";

/** Where a comment is, without the words that were there. */
export type PageSpotPlace = Omit<PageSpot, "text">;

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

/**
 * A commented place as it stands in the page now. One copy of a block drawn from a list follows its
 * own entry there, wherever that has moved to, and is lost when the entry changed.
 */
export function followPageSpot<T extends PageSpotPlace>(
  marks: readonly PageMark[],
  spot: T,
): T | undefined {
  const found = findPageSpot(marks, spot);
  if (!found) return undefined;
  const { start, end, copies = [] } = found;
  let { repeat } = spot;
  if (spot.copy) {
    repeat = copies.indexOf(spot.copy);
    if (repeat < 0 || copies.lastIndexOf(spot.copy) !== repeat) return undefined;
  }
  // The page may show one of several copies, and a list of one entry draws no copies.
  if (copies.length) repeat = copies.length > 1 ? (repeat ?? 0) : undefined;
  return { ...spot, start, end, repeat };
}

/** Two picks of the same place are one comment. */
export function pagePickKey({ spot, path, words }: PagePick): string {
  return JSON.stringify([
    spot.start,
    spot.end,
    spot.hash,
    spot.copy ?? spot.repeat ?? 0,
    path ?? [],
    words ? spot.text : "",
  ]);
}

type Range = Pick<PageMark, "start" | "end">;
/** A block to outline; `repeat` names the copy when only one of several was asked for. */
type ChangedPageMark = PageMark & Pick<PageSpot, "repeat" | "copy">;
type Node = { mark: PageMark; children: Node[] };

function markTree(marks: readonly PageMark[]): Node[] {
  const roots: Node[] = [];
  const open: Node[] = [];
  for (const mark of marks) {
    while (open.length && open.at(-1)!.mark.end < mark.end) open.pop();
    const node = { mark, children: [] };
    (open.at(-1)?.children ?? roots).push(node);
    open.push(node);
  }
  return roots;
}

/**
 * What to outline in a new version: the commented blocks as they stand now, changed or not, and the innermost
 * blocks with new text elsewhere. Blocks that did not change are lined up first, so one that was
 * removed or added never makes its neighbour look changed.
 */
export function changedPageMarks(
  before: readonly PageMark[],
  after: readonly PageMark[],
  commented: readonly (Range & Pick<PageSpot, "repeat" | "copy">)[] = [],
): ChangedPageMark[] {
  const known = new Set(before.map((mark) => mark.hash));
  const commentsOn = ({ mark }: Node) =>
    commented.filter((spot) => spot.start === mark.start && spot.end === mark.end);
  const asked: ChangedPageMark[] = [];
  const other: ChangedPageMark[] = [];
  const answer = (old: Node, { mark }: Node) => {
    // In a list that grew or shrank, the number no longer says which copy it was.
    const same = old.mark.copies?.length === mark.copies?.length;
    for (const { repeat, copy: known } of commentsOn(old)) {
      const copy = known && mark.copies?.[repeat ?? 0];
      asked.push({
        ...mark,
        ...(same && repeat !== undefined ? { repeat, ...(copy ? { copy } : {}) } : {}),
      });
    }
  };
  /** A block that did not change is still where the comments on it are answered. */
  function same(old: Node, now: Node): void {
    if (commentsOn(old).length) answer(old, now);
    else for (const [index, child] of old.children.entries()) same(child, now.children[index]!);
  }
  /** False when nothing in there is new. */
  function fresh({ mark, children }: Node): boolean {
    if (known.has(mark.hash)) return false;
    if (!children.map(fresh).includes(true)) other.push(mark);
    return true;
  }
  /** Whether the blocks inside account for the change of the one around them. */
  function compare(old: readonly Node[], now: readonly Node[]): boolean {
    let explained = false;
    let from = 0;
    let waiting: Node[] = [];
    const gap = (until: number) => {
      const gone = old.slice(from, until);
      const came = waiting;
      waiting = [];
      if (gone.length === came.length) {
        gone.forEach((node, index) => {
          const next = came[index]!;
          explained = true;
          if (commentsOn(node).length) answer(node, next);
          else if (!compare(node.children, next.children) && !known.has(next.mark.hash))
            other.push(next.mark);
        });
      } else if (gone.some((node) => commentsOn(node).length)) {
        explained = true;
        asked.push(...came.filter(({ mark }) => !known.has(mark.hash)).map(({ mark }) => mark));
      } else explained = came.map(fresh).includes(true) || explained;
    };
    for (const node of now) {
      const at = old.findIndex(({ mark }, index) => index >= from && mark.hash === node.mark.hash);
      if (at < 0) {
        waiting.push(node);
        continue;
      }
      gap(at);
      same(old[at]!, node);
      from = at + 1;
    }
    gap(old.length);
    return explained;
  }
  compare(markTree(before), markTree(after));
  return [...asked, ...other].slice(0, PAGE_CHANGED_MAX);
}
