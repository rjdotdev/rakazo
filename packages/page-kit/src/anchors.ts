/// <reference path="./sucrase-parser.d.ts" />
// Sucrase's own parser, pinned with it, so the ranges are the ones the compiler reads.
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";
import { SAME_TEXT, textSimilarity } from "./text-similarity.js";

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
        name: /^(?:React\.)?Fragment$/.test(name) ? "" : name,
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
type PageAnchor = {
  start: number;
  end: number;
  hash: string;
  component?: string;
  quote?: string;
  parent?: { component: string; occurrence: number };
};

/** The words an element says: its source without the tags and braces around them. */
const sayings = (source: string, element: SourceElement) =>
  source.slice(element.start, element.end).replace(/<[^>]*>|[{}]/g, " ");

/**
 * The elements of `after` whose text is new: no element of `before` reads the same. An element
 * that holds another new one is left out, so a one-word edit names that word's element, not the
 * page around it.
 */
export function changedElements(before: string, after: string): SourceElement[] {
  const known = new Set(pageElements(before).map((element) => element.hash));
  const fresh = pageElements(after).filter((element) => !known.has(element.hash));
  return fresh.filter(
    (element) =>
      !fresh.some(
        (other) => other !== element && other.start >= element.start && other.end <= element.end,
      ),
  );
}

/**
 * The element an anchor means in the page as it is now: the one at the same range with the same
 * text, else the one with the same text elsewhere (nearest first), else the smallest element that
 * holds the quote. Then, for a block someone reworded, one of its kind that still says most of
 * `words` (what the block showed or the quote), one of that kind in the same section, and last the
 * section itself. Nothing past that: an anchor that finds none is lost.
 */
export function resolveAnchor(
  source: string,
  anchor: PageAnchor,
  words = anchor.quote ?? "",
): SourceElement | null {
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
  const moved = nearest(elements.filter((element) => element.hash === anchor.hash));
  if (moved) return moved;
  if (anchor.quote) {
    const quote = anchor.quote;
    const holding = elements.filter((element) =>
      source.slice(element.start, element.end).includes(quote),
    );
    const smallest = Math.min(...holding.map((element) => element.end - element.start));
    const found = nearest(holding.filter((element) => element.end - element.start === smallest));
    if (found) return found;
  }
  const kind = elements.filter((element) => element.name === anchor.component);
  const best = (candidates: SourceElement[]) =>
    candidates
      .map((element) => ({ element, score: textSimilarity(words, sayings(source, element)) }))
      .filter(({ score }) => words && score >= SAME_TEXT)
      .sort(
        (a, b) =>
          b.score - a.score || a.element.end - a.element.start - (b.element.end - b.element.start),
      )[0]?.element;
  const reworded = best(kind);
  if (reworded) return reworded;
  const section = anchor.parent
    ? elements.filter((element) => element.name === anchor.parent?.component)[
        anchor.parent.occurrence
      ]
    : undefined;
  if (!section) return null;
  const inside = kind.filter(
    (element) =>
      element !== section && element.start >= section.start && element.end <= section.end,
  );
  return best(inside) ?? (inside.length === 1 ? inside[0]! : section);
}
