/// <reference path="./sucrase-parser.d.ts" />
import { shippedHash } from "@rakazo/core";
import type { PageMark } from "@rakazo/core/page-spots";
// Sucrase's own parser, pinned with it, so the ranges are the ones the compiler reads.
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

export type Tokens = ReturnType<typeof parse>["tokens"];
export type Range = { start: number; end: number };

type Element = Range & {
  /** Empty for a fragment. */
  name: string;
  nameEnd: number;
  /** The title and summary written on a Page: text of its own that can be commented on. */
  fields: (Range & { name: string })[];
};

export type PageSyntax = {
  source: string;
  tokens: Tokens;
  elements: Element[];
  /** Nesting after each token, and the shallowest point it touches, over brackets and elements. */
  after: Int32Array;
  low: Int32Array;
  /** 1 after a token where an element's children stand, 0 inside a tag or an expression. */
  children: Uint8Array;
};

const FRAGMENTS = new Set(["Fragment", "React.Fragment"]);
const FIELDS = new Set(["title", "summary"]);
const OPENS = new Set<TokenType>([
  TokenType.braceL,
  TokenType.braceBarL,
  TokenType.bracketL,
  TokenType.parenL,
  TokenType.dollarBraceL,
]);
const CLOSES = new Set<TokenType>([
  TokenType.braceR,
  TokenType.braceBarR,
  TokenType.bracketR,
  TokenType.parenR,
]);

type Open =
  | { kind: "element"; element: Element; inTag: boolean }
  | { kind: "bracket" };

/** How a page's source nests, or null when it does not parse. */
export function readPageSyntax(source: string): PageSyntax | null {
  let tokens: Tokens;
  try {
    tokens = parse(source, true, false, false).tokens;
  } catch {
    return null;
  }
  const elements: Element[] = [];
  const after = new Int32Array(tokens.length);
  const low = new Int32Array(tokens.length);
  const children = new Uint8Array(tokens.length);
  const open: Open[] = [];
  let depth = 0;
  let closing = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const top = open.at(-1);
    low[index] = depth;
    if (OPENS.has(token.type)) {
      open.push({ kind: "bracket" });
      depth += 1;
    } else if (CLOSES.has(token.type)) {
      depth -= 1;
      low[index] = depth;
      open.pop();
    } else if (token.type === TokenType.jsxTagStart) {
      if (tokens[index + 1]?.type === TokenType.slash) {
        closing = true;
        low[index] = depth - 1;
      } else {
        // `<A.B>` is a name, a dot and a name; a mark goes after the last of them.
        let at = index + 1;
        let nameEnd = token.end;
        while (tokens[at]?.type === TokenType.jsxName) {
          nameEnd = tokens[at]!.end;
          if (tokens[at + 1]?.type !== TokenType.dot) break;
          at += 2;
        }
        const name = source.slice(token.end, nameEnd).replace(/\s/g, "");
        const element: Element = {
          start: token.start,
          end: token.end,
          name: FRAGMENTS.has(name) ? "" : name,
          nameEnd,
          fields: [],
        };
        open.push({ kind: "element", element, inTag: true });
        depth += 1;
      }
    } else if (token.type === TokenType.jsxTagEnd && top?.kind === "element") {
      if (closing || tokens[index - 1]?.type === TokenType.slash) {
        closing = false;
        open.pop();
        depth -= 1;
        low[index] = depth;
        elements.push({ ...top.element, end: token.end });
      } else top.inTag = false;
    } else if (
      token.type === TokenType.jsxName &&
      top?.kind === "element" &&
      top.inTag &&
      top.element.name === "Page" &&
      tokens[index + 1]?.type === TokenType.eq &&
      FIELDS.has(source.slice(token.start, token.end))
    ) {
      const value = tokens[index + 2]!;
      top.element.fields.push({
        name: source.slice(token.start, token.end),
        start: value.start,
        end: value.type === TokenType.string ? value.end : closeOf(tokens, index + 2),
      });
    }
    after[index] = depth;
    const inside = open.at(-1);
    children[index] = inside?.kind === "element" && !inside.inTag && !closing ? 1 : 0;
  }
  elements.sort((a, b) => a.start - b.start || b.end - a.end);
  return { source, tokens, elements, after, low, children };
}

/** Where the bracket opened by the token at `index` ends. */
export function closeOf(tokens: Tokens, index: number): number {
  let depth = 0;
  for (let at = index; at < tokens.length; at++) {
    if (OPENS.has(tokens[at]!.type)) depth += 1;
    else if (CLOSES.has(tokens[at]!.type) && --depth === 0) return tokens[at]!.end;
  }
  return tokens.at(-1)?.end ?? 0;
}

const hash = (text: string) => shippedHash(text).toString(16).padStart(8, "0");

function elementMark(source: string, { name, start, end }: Element): PageMark {
  return { name, start, end, hash: hash(source.slice(start, end)) };
}

function fieldMark(source: string, { name, start, end }: Element["fields"][number]): PageMark {
  return { name: `Page.${name}`, start, end, hash: hash(`${name}:${source.slice(start, end)}`) };
}

/** Every place of a page a comment can point at. */
export function sourceMarks({ source, elements }: PageSyntax): PageMark[] {
  return elements.flatMap((element) =>
    element.name
      ? [
          elementMark(source, element),
          ...element.fields.map((field) => fieldMark(source, field)),
        ]
      : [],
  );
}

/**
 * The source with each element carrying its mark as an attribute, which the viewer reads back.
 * Null when the page has nothing to mark.
 */
export function markPageSource(source: string): string | null {
  const syntax = readPageSyntax(source);
  if (!syntax) return null;
  const text = (attribute: string, mark: PageMark) =>
    ` ${attribute}="${mark.start}:${mark.end}:${mark.hash}:${mark.name}"`;
  let out = "";
  let from = 0;
  for (const element of syntax.elements) {
    if (!element.name) continue;
    out += source.slice(from, element.nameEnd) + text("data-rk", elementMark(source, element));
    for (const field of element.fields)
      out += text(`data-rk-${field.name}`, fieldMark(source, field));
    from = element.nameEnd;
  }
  return from ? out + source.slice(from) : null;
}
