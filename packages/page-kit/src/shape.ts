/// <reference path="./sucrase-parser.d.ts" />
// The compiler's own parser, so a page's structure is read the way the page runs.
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

type PageElement = {
  tag: string;
  /** The props written as plain strings: a string literal, bare or in braces. */
  props: Record<string, string>;
  /** The tag of the element that opens right after this one's opening tag, if one does. */
  firstChild?: string;
};

/** The modules a page's `import` statements name, and its JSX elements, in source order. */
export function pageShape(source: string): { imports: string[]; elements: PageElement[] } {
  const imports: string[] = [];
  const elements: PageElement[] = [];
  let tokens: ReturnType<typeof parse>["tokens"];
  try {
    tokens = parse(source, true, false, false).tokens;
  } catch {
    return { imports, elements };
  }
  const text = (index: number) => source.slice(tokens[index]!.start, tokens[index]!.end);
  tokens.forEach((token, index) => {
    if (token.type === TokenType._import) {
      let at = index + 1;
      while (at < tokens.length && tokens[at]!.type !== TokenType.string) {
        const type = tokens[at]!.type;
        if (type === TokenType.parenL || type === TokenType.dot) return;
        at++;
      }
      if (at < tokens.length) imports.push(text(at).slice(1, -1));
    } else if (
      token.type === TokenType.jsxTagStart &&
      tokens[index + 1]?.type === TokenType.jsxName
    ) {
      const element: PageElement = { tag: text(index + 1), props: {} };
      let braces = 0;
      let at = index + 2;
      for (; at < tokens.length; at++) {
        const type = tokens[at]!.type;
        if (type === TokenType.braceL) braces++;
        else if (type === TokenType.braceR) braces--;
        else if (type === TokenType.jsxTagEnd && braces === 0) break;
        else if (
          type === TokenType.jsxName &&
          braces === 0 &&
          tokens[at + 1]?.type === TokenType.eq
        ) {
          const braced = tokens[at + 2]?.type === TokenType.braceL;
          const value = tokens[at + (braced ? 3 : 2)];
          if (value?.type === TokenType.string) {
            element.props[text(at)] = source.slice(value.start + 1, value.end - 1);
          }
        }
      }
      const child = tokens[at + 1];
      if (
        tokens[at - 1]?.type !== TokenType.slash &&
        child?.type === TokenType.jsxTagStart &&
        tokens[at + 2]?.type === TokenType.jsxName
      ) {
        element.firstChild = text(at + 2);
      }
      elements.push(element);
    }
  });
  return { imports, elements };
}
