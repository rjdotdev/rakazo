import { IdentifierRole } from "sucrase/dist/parser/tokenizer/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";
import type { PageSyntax, Range } from "./page-source.js";
import { closeOf } from "./page-source.js";

/** Something a page's blocks read by name: a constant, a function, or an entry of its data. */
export type PageValue = {
  names: string[];
  /** What a change to it rewrites; an entry of the data has no place in the code. */
  range?: Range;
  uses: number[];
};

export const within = (ranges: readonly Range[], at: number) =>
  ranges.some((range) => at >= range.start && at < range.end);

const DECLARES = new Set<TokenType>([TokenType._const, TokenType._let, TokenType._var]);

/** Tokens that carry an expression on from the line before; any other starts a new statement. */
const CONTINUES = new Set<TokenType>([
  TokenType.parenL,
  TokenType.bracketL,
  TokenType.backQuote,
  TokenType.dot,
  TokenType.questionDot,
  TokenType.question,
  TokenType.colon,
  TokenType.eq,
  TokenType.assign,
  TokenType.arrow,
  TokenType.pipeline,
  TokenType.nullishCoalescing,
  TokenType.logicalOR,
  TokenType.logicalAND,
  TokenType.bitwiseOR,
  TokenType.bitwiseXOR,
  TokenType.bitwiseAND,
  TokenType.equality,
  TokenType.lessThan,
  TokenType.greaterThan,
  TokenType.relationalOrEqual,
  TokenType.bitShiftL,
  TokenType.bitShiftR,
  TokenType.plus,
  TokenType.minus,
  TokenType.modulo,
  TokenType.star,
  TokenType.slash,
  TokenType.exponent,
  TokenType._in,
  TokenType._instanceof,
]);

const ENDS_EXPRESSION = new Set<TokenType>([
  TokenType.name,
  TokenType.num,
  TokenType.bigint,
  TokenType.decimal,
  TokenType.regexp,
  TokenType.string,
  TokenType.backQuote,
  TokenType.parenR,
  TokenType.bracketR,
  TokenType.braceR,
  TokenType.jsxTagEnd,
  TokenType.postIncDec,
  TokenType._this,
  TokenType._null,
  TokenType._true,
  TokenType._false,
]);

const USES = new Set<IdentifierRole | null>([
  IdentifierRole.Access,
  IdentifierRole.ExportAccess,
  IdentifierRole.ImportAccess,
  IdentifierRole.ObjectShorthand,
]);

const DECLARATIONS = new Set<IdentifierRole | null>([
  IdentifierRole.TopLevelDeclaration,
  IdentifierRole.FunctionScopedDeclaration,
  IdentifierRole.BlockScopedDeclaration,
  IdentifierRole.ObjectShorthandTopLevelDeclaration,
  IdentifierRole.ObjectShorthandFunctionScopedDeclaration,
  IdentifierRole.ObjectShorthandBlockScopedDeclaration,
]);

/** Kit names that read an entry of the page's data by the id they are given. */
const READERS = new Set(["useSource", "useCollection", "WidgetPreview"]);

/** The index after the expression starting at token `from`. */
export function expressionEnd({ source, tokens, after, low }: PageSyntax, from: number): number {
  const depth = from ? after[from - 1]! : 0;
  for (let at = from; at < tokens.length; at++) {
    const { type, start } = tokens[at]!;
    if (type === TokenType.eof || low[at]! < depth) return at;
    if (at === from || after[at - 1] !== depth) continue;
    if (type === TokenType.comma || type === TokenType.semi) return at;
    const previous = tokens[at - 1]!;
    if (
      !CONTINUES.has(type) &&
      ENDS_EXPRESSION.has(previous.type) &&
      source.slice(previous.end, start).includes("\n")
    )
      return at;
  }
  return tokens.length;
}

/**
 * The page's values and every place each is read. Uses are matched by name whatever the scope, so
 * a name declared twice counts the uses of both: a value can look shared when it is not, never the
 * other way round.
 */
export function pageValues(syntax: PageSyntax, dataIds: readonly string[]): PageValue[] {
  const { source, tokens, after } = syntax;
  const textOf = (index: number) => source.slice(tokens[index]!.start, tokens[index]!.end);
  const values: PageValue[] = [];
  const uses = new Map<string, number[]>();
  const entryUses = new Map<string, number[]>();
  /** An id worked out while the page runs could be any entry. */
  const unknownReads: number[] = [];
  const add = (map: Map<string, number[]>, key: string, at: number) => {
    const known = map.get(key);
    if (known) known.push(at);
    else map.set(key, [at]);
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (DECLARES.has(token.type)) {
      const depth = after[index]!;
      let at = index + 1;
      while (at < tokens.length) {
        const names: string[] = [];
        for (; at < tokens.length; at++) {
          if (after[at] === depth && tokens[at]!.type === TokenType.eq) break;
          if (after[at]! < depth) break;
          if (after[at] === depth && tokens[at]!.type === TokenType.semi) break;
          if (DECLARATIONS.has(tokens[at]!.identifierRole)) names.push(textOf(at));
        }
        if (tokens[at]?.type !== TokenType.eq) break;
        const end = expressionEnd(syntax, at + 1);
        values.push({
          names,
          range: { start: tokens[at + 1]!.start, end: tokens[end - 1]!.end },
          uses: [],
        });
        if (tokens[end]?.type !== TokenType.comma) break;
        at = end + 1;
      }
    } else if (token.type === TokenType._function) {
      const name = tokens[index + 1]?.type === TokenType.star ? index + 2 : index + 1;
      if (tokens[name + 1]?.type !== TokenType.parenL) continue;
      const parametersEnd = closeOf(tokens, name + 1);
      const body = tokens.findIndex(({ start }, at) => at > name && start >= parametersEnd);
      values.push({
        names: [textOf(name)],
        range: { start: tokens[name + 1]!.start, end: closeOf(tokens, body) },
        uses: [],
      });
    } else if (token.type === TokenType.name || token.type === TokenType.jsxName) {
      if (READERS.has(textOf(index)) && tokens[index - 1]?.type !== TokenType.slash) {
        const id = entryRead(syntax, index);
        if (id === undefined) unknownReads.push(token.start);
        else add(entryUses, id, token.start);
      }
      const previous = tokens[index - 1]?.type;
      const used =
        token.identifierRole == null
          ? token.type === TokenType.name &&
            previous !== TokenType.dot &&
            previous !== TokenType.questionDot
          : USES.has(token.identifierRole);
      if (!used) continue;
      add(uses, textOf(index), token.start);
    }
  }
  for (const value of values)
    value.uses = value.names
      .flatMap((name) => uses.get(name) ?? [])
      // A function that calls itself is not used by that.
      .filter((at) => !within([value.range!], at));
  return [
    ...values,
    ...dataIds.map((id) => ({
      names: [id],
      uses: [...(entryUses.get(id) ?? []), ...unknownReads],
    })),
  ];
}

/** The entry a reader names, or undefined when that is worked out while the page runs. */
function entryRead({ source, tokens }: PageSyntax, index: number): string | undefined {
  let value = index + 2;
  if (tokens[index]!.type === TokenType.jsxName) {
    const isSource = (at: number) =>
      tokens[at]!.type === TokenType.jsxName &&
      source.slice(tokens[at]!.start, tokens[at]!.end) === "source";
    let at = index + 1;
    while (tokens[at]!.type !== TokenType.jsxTagEnd && !isSource(at)) at += 1;
    value = at + 2;
  } else {
    const next = tokens[index + 3]?.type;
    if (
      tokens[index + 1]?.type !== TokenType.parenL ||
      (next !== TokenType.parenR && next !== TokenType.comma)
    )
      return undefined;
  }
  const token = tokens[value];
  return token?.type === TokenType.string
    ? source.slice(token.start + 1, token.end - 1)
    : undefined;
}
