/// <reference path="./sucrase-parser.d.ts" />
// Sucrase's own parser, pinned with it, so the ranges are the ones the compiler reads.
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

/** One JSX element in the page source: where it sits, what it is called, and what it says. */
type SourceElement = {
  start: number;
  end: number;
  /** Where the tag name ends, so an attribute can be written after it. */
  nameEnd: number;
  name: string;
  hash: string;
};

/** Eight hex digits that change with the text. It tells edited text from moved text, nothing more. */
export function sourceHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const FRAGMENTS = new Set(["Fragment", "React.Fragment"]);

type Frame = { start: number; name: string; nameEnd: number; opening: boolean };

/**
 * Every JSX element of a page, in source order of their start. Fragments have no name to stamp and
 * are left out. A source the parser rejects has none.
 */
export function pageElements(source: string): SourceElement[] {
  let tokens: ReturnType<typeof parse>["tokens"];
  try {
    tokens = parse(source, true, false, false).tokens;
  } catch {
    return [];
  }
  const found: SourceElement[] = [];
  const open: Frame[] = [];
  const finish = (frame: Frame, end: number) => {
    if (frame.name)
      found.push({
        start: frame.start,
        end,
        nameEnd: frame.nameEnd,
        name: frame.name,
        hash: sourceHash(source.slice(frame.start, end)),
      });
  };
  let closing = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.type === TokenType.jsxTagStart) {
      if (tokens[index + 1]?.type === TokenType.slash) {
        closing = true;
        continue;
      }
      // `<A.B>` is a name, a dot and a name; the attribute goes after the last of them.
      let at = index + 1;
      let nameEnd = token.end;
      while (tokens[at]?.type === TokenType.jsxName) {
        nameEnd = tokens[at]!.end;
        if (tokens[at + 1]?.type !== TokenType.dot) break;
        at += 2;
      }
      const name = source.slice(token.end, nameEnd);
      open.push({
        start: token.start,
        name: FRAGMENTS.has(name) ? "" : name,
        nameEnd,
        opening: true,
      });
    } else if (token.type === TokenType.jsxTagEnd) {
      const top = open.at(-1);
      if (!top) continue;
      if (closing) {
        closing = false;
        open.pop();
        finish(top, token.end);
      } else if (top.opening) {
        if (tokens[index - 1]?.type === TokenType.slash) {
          open.pop();
          finish(top, token.end);
        } else top.opening = false;
      }
    }
  }
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** The source with each element carrying `data-rk="start:end:hash:name"`, positions in `source`. */
export function stampElements(source: string): string {
  let out = "";
  let from = 0;
  for (const element of [...pageElements(source)].sort((a, b) => a.nameEnd - b.nameEnd)) {
    out += `${source.slice(from, element.nameEnd)} data-rk="${element.start}:${element.end}:${element.hash}:${element.name}"`;
    from = element.nameEnd;
  }
  return out + source.slice(from);
}

/** What a comment's anchor needs to find its element again. */
type PageAnchor = { start: number; end: number; hash: string };

/**
 * The element an anchor means in the page as it is now: the one at the same range with the same
 * text, else the one with the same text elsewhere (nearest first). Nothing past that: an anchor
 * that finds none is lost, never moved to another block or to the section around it.
 */
export function resolveAnchor(source: string, anchor: PageAnchor): SourceElement | null {
  const elements = pageElements(source);
  const exact = elements.find(
    (element) =>
      element.start === anchor.start && element.end === anchor.end && element.hash === anchor.hash,
  );
  if (exact) return exact;
  const nearest = (candidates: SourceElement[]) =>
    candidates.sort(
      (a, b) => Math.abs(a.start - anchor.start) - Math.abs(b.start - anchor.start),
    )[0] ?? null;
  return nearest(elements.filter((element) => element.hash === anchor.hash));
}

/**
 * Whether `after` differs from `before` anywhere outside `ranges` (positions in `before`): every
 * stretch of `before` between the ranges must come through unchanged and in order, and what sits
 * in a range, or grows out of its edge, may be anything.
 */
export function changesOutside(
  before: string,
  after: string,
  ranges: readonly { start: number; end: number }[],
): boolean {
  if (!ranges.length) return before !== after;
  const merged: { start: number; end: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  const gaps: string[] = [];
  let at = 0;
  for (const range of merged) {
    gaps.push(before.slice(at, range.start));
    at = range.end;
  }
  gaps.push(before.slice(at));
  const first = gaps[0]!;
  const last = gaps[gaps.length - 1]!;
  const limit = after.length - last.length;
  if (!after.startsWith(first) || !after.endsWith(last) || limit < first.length) return true;
  let from = first.length;
  for (const gap of gaps.slice(1, -1)) {
    const found = after.indexOf(gap, from);
    if (found === -1 || found + gap.length > limit) return true;
    from = found + gap.length;
  }
  return false;
}
