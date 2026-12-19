/// <reference path="./sucrase-parser.d.ts" />
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

export function pageTokens(source: string) {
  try {
    return parse(source, true, false, false).tokens;
  } catch {
    return [];
  }
}

export function pageAssets(source: string): string[] {
  const modules: string[] = [];
  const tokens = pageTokens(source);
  tokens.forEach((token, index) => {
    if (
      token.type === TokenType.jsxName &&
      source.slice(token.start, token.end) === "font" &&
      tokens[index + 1]?.type === TokenType.eq
    ) {
      const value = tokens[index + (tokens[index + 2]?.type === TokenType.braceL ? 3 : 2)];
      if (value?.type === TokenType.string)
        modules.push(`font-${source.slice(value.start + 1, value.end - 1)}`);
    }
    if (token.type !== TokenType._import) return;
    for (let at = index + 1; at < tokens.length; at++) {
      const { type, start, end } = tokens[at]!;
      if (type === TokenType.parenL || type === TokenType.dot) return;
      if (type === TokenType.string) {
        modules.push(source.slice(start + 1, end - 1));
        break;
      }
    }
  });
  return modules;
}
