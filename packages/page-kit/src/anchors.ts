/// <reference path="./sucrase-parser.d.ts" />
// Sucrase's own parser, pinned with it, so the ranges are the ones the compiler reads.
import { shippedHash } from "@rakazo/core";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";
import { pageTokens } from "./shape.js";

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
  return shippedHash(text).toString(16).padStart(8, "0");
}

const FRAGMENTS = new Set(["Fragment", "React.Fragment"]);

type Frame = Pick<SourceElement, "start" | "name" | "nameEnd">;

/**
 * Every JSX element of a page, in source order of their start. Fragments have no name to stamp and
 * are left out. A source the parser rejects has none.
 */
export function pageElements(source: string): SourceElement[] {
  const tokens = pageTokens(source);
  const found: SourceElement[] = [];
  const open: Frame[] = [];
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
      });
    } else if (token.type === TokenType.jsxTagEnd) {
      if (!closing && tokens[index - 1]?.type !== TokenType.slash) continue;
      closing = false;
      const frame = open.pop();
      if (frame?.name)
        found.push({
          ...frame,
          end: token.end,
          hash: sourceHash(source.slice(frame.start, token.end)),
        });
    }
  }
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** The source with each element carrying `data-rk="start:end:hash:name"`, positions in `source`. */
export function stampElements(source: string): string {
  let out = "";
  let from = 0;
  for (const element of pageElements(source)) {
    out += `${source.slice(from, element.nameEnd)} data-rk="${element.start}:${element.end}:${element.hash}:${element.name}"`;
    from = element.nameEnd;
  }
  return out + source.slice(from);
}

/** What a comment's anchor needs to find its element again. */
type PageAnchor = { start: number; end: number; hash: string };

/**
 * The element an anchor means in the page as it is now: the one at the same range with the same
 * text, else the only one with the same text elsewhere. Nothing past that: an anchor that finds
 * none, or cannot tell between several, is lost, never moved to another block.
 */
export function resolveAnchor(elements: SourceElement[], anchor: PageAnchor): SourceElement | null {
  const same = elements.filter((element) => element.hash === anchor.hash);
  return (
    same.find((element) => element.start === anchor.start && element.end === anchor.end) ??
    (same.length === 1 ? same[0]! : null)
  );
}
