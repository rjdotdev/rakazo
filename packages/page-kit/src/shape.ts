/// <reference path="./sucrase-parser.d.ts" />
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

/** The modules a page's `import` statements name, read with the compiler's own parser. */
export function importedModules(source: string): string[] {
  const modules: string[] = [];
  let tokens: ReturnType<typeof parse>["tokens"];
  try {
    tokens = parse(source, true, false, false).tokens;
  } catch {
    return modules;
  }
  tokens.forEach((token, index) => {
    if (token.type !== TokenType._import) return;
    for (let at = index + 1; at < tokens.length; at++) {
      const { type, start, end } = tokens[at]!;
      if (type === TokenType.parenL || type === TokenType.dot) return;
      if (type === TokenType.string) return void modules.push(source.slice(start + 1, end - 1));
    }
  });
  return modules;
}
