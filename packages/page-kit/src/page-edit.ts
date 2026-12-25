import type { PageMark } from "@rakazo/core/page-spots";
import { findPageSpot } from "@rakazo/core/page-spots";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";
import { pageData } from "./compile.js";
import type { PageSyntax, Range } from "./page-source.js";
import { closeOf, readPageSyntax, sourceMarks } from "./page-source.js";
import type { PageValue } from "./page-values.js";
import { expressionEnd, pageValues, within } from "./page-values.js";

/** A part of the source that may change; `spot` when it holds a commented place. */
type OpenRange = Range & { spot: boolean };

export type PageEditCheck =
  | { ok: true; spots: Range[] }
  /** `shared` names the values that commented and other parts of the page both use. */
  | { ok: false; shared: string[] };

/** Tries at lining up the unchanged text of two versions before a change counts as outside. */
const MAX_TRIES = 10_000;

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The index of the first token at or after `offset`. */
function tokenAt({ tokens }: PageSyntax, offset: number): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tokens[middle]!.start < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Whether what stands between two offsets is one whole thing of the kind its place takes. */
function fits(syntax: PageSyntax, start: number, end: number): boolean {
  const { tokens, after, low, children } = syntax;
  const first = tokenAt(syntax, start);
  const last = tokenAt(syntax, end);
  const depth = first ? after[first - 1]! : 0;
  for (let at = first; at < last; at++) if (low[at]! < depth) return false;
  if (last > first && after[last - 1] !== depth) return false;
  if (first && children[first - 1]) return true;
  if (first === last || tokens[last - 1]!.end > end) return false;
  const before = tokens[first - 1]?.type;
  const beforeThat = tokens[first - 2]?.type;
  // An attribute's value: a string, or one pair of braces.
  if (before === TokenType.eq && beforeThat === TokenType.jsxName)
    return (
      closeOf(tokens, first) === tokens[last - 1]!.end ||
      (last === first + 1 && tokens[first]!.type === TokenType.string)
    );
  // A function's parameters and body.
  if (
    before === TokenType.name &&
    (beforeThat === TokenType._function || beforeThat === TokenType.star)
  ) {
    const body = tokenAt(syntax, closeOf(tokens, first));
    return (
      tokens[first]!.type === TokenType.parenL &&
      tokens[body]?.type === TokenType.braceL &&
      closeOf(tokens, body) === tokens[last - 1]!.end
    );
  }
  return expressionEnd(syntax, first) >= last;
}

const TEXT = new Set<TokenType>([TokenType.jsxText, TokenType.jsxEmptyText]);

/** The code tokens of a stretch, placed from its start, so commenting it out shows. */
function codeTokens(syntax: PageSyntax, start: number, end: number): string {
  const { tokens } = syntax;
  const last = tokenAt(syntax, end);
  let found = "";
  for (let at = tokenAt(syntax, start); at < last; at++)
    if (!TEXT.has(tokens[at]!.type)) found += `${tokens[at]!.type}:${tokens[at]!.start - start},`;
  return found;
}

function merged(syntax: PageSyntax, ranges: readonly OpenRange[]): OpenRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: OpenRange[] = [];
  for (const range of sorted) {
    const last = out.at(-1);
    const joins =
      last &&
      (range.start < last.end ||
        // Neighbours with only space between them are one place, so a change may move the space.
        (!syntax.source.slice(last.end, range.start).trim() &&
          syntax.children[tokenAt(syntax, range.start) - 1] === 1));
    if (joins) {
      last.end = Math.max(last.end, range.end);
      last.spot ||= range.spot;
    } else out.push({ ...range });
  }
  return out;
}

/** The spots and every value that nothing else on the page uses, which belong to them. */
function openRanges(syntax: PageSyntax, spots: readonly Range[], values: readonly PageValue[]) {
  const open: OpenRange[] = spots.map(({ start, end }) => ({ start, end, spot: true }));
  const owned = new Set<PageValue>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const value of values) {
      if (owned.has(value) || !value.uses.length) continue;
      if (!value.uses.every((at) => within(open, at))) continue;
      owned.add(value);
      if (value.range) open.push({ ...value.range, spot: false });
      grew = true;
    }
  }
  return { open, owned };
}

/** Lines up the text outside `open` with the new source; where each open range is there, or null. */
function lineUp(
  before: PageSyntax,
  after: PageSyntax,
  open: readonly OpenRange[],
  from: { before: number; after: number },
): OpenRange[] | null {
  const kept = [from.before, ...open.map((range) => range.end)].map((start, index) => ({
    start,
    end: open[index]?.start ?? before.source.length,
  }));
  const texts = kept.map(({ start, end }) => before.source.slice(start, end));
  const code = kept.map(({ start, end }) => codeTokens(before, start, end));
  const same = (index: number, at: number) =>
    after.source.startsWith(texts[index]!, at) &&
    codeTokens(after, at, at + texts[index]!.length) === code[index];
  if (!same(0, from.after)) return null;
  const failed = new Set<string>();
  let tries = 0;
  /** Places range `index` at `start` and the rest after it. */
  const place = (index: number, start: number): OpenRange[] | null => {
    if (index === open.length) return start === after.source.length ? [] : null;
    const key = `${index}:${start}`;
    if (failed.has(key)) return null;
    const text = texts[index + 1]!;
    const isLast = index === open.length - 1;
    let at = isLast ? after.source.length - text.length : after.source.indexOf(text, start);
    while (at >= start && tries++ < MAX_TRIES) {
      if (same(index + 1, at) && fits(after, start, at)) {
        const rest = place(index + 1, at + text.length);
        if (rest) return [{ start, end: at, spot: open[index]!.spot }, ...rest];
      }
      if (isLast) break;
      at = after.source.indexOf(text, at + 1);
    }
    failed.add(key);
    return null;
  };
  return place(0, from.after + texts[0]!.length);
}

/**
 * Whether `after` changes only the commented spots of `before`, and where they stand then. A
 * constant, a function or an entry of the page's data that only the spots use is part of them; one
 * that another part of the page uses too is not.
 */
export function checkPageEdit(
  before: string,
  after: string,
  spots: readonly Range[],
): PageEditCheck {
  const old = readPageSyntax(before);
  const next = readPageSyntax(after);
  if (!old || !next) return { ok: false, shared: [] };
  const oldData = pageData(before);
  const newData = pageData(after);
  const ids = [...new Set([...Object.keys(oldData.entries), ...Object.keys(newData.entries)])];
  const values = pageValues(old, ids);
  for (const value of values) {
    const entry = value.range ? undefined : oldData.entries[value.names[0]!];
    // The Home Screen widget shows its entry too, outside the page.
    if (entry && typeof entry === "object" && "widget" in entry) value.uses.push(-1);
  }
  const { open, owned } = openRanges(old, spots, values);
  const shared: PageValue[] = [];
  const read: Range[] = [...open];
  for (let grew = true; grew; ) {
    grew = false;
    for (const value of values) {
      if (owned.has(value) || shared.includes(value)) continue;
      if (!value.uses.some((at) => within(read, at))) continue;
      shared.push(value);
      if (value.range) read.push(value.range);
      grew = true;
    }
  }
  const changedIds = new Set(ids.filter((id) => !sameJson(oldData.entries[id], newData.entries[id])));
  const changedEntries = values.filter((value) => !value.range && changedIds.has(value.names[0]!));
  const start = { before: oldData.end, after: newData.end };
  const placed = lineUp(old, next, merged(old, open), start);
  if (placed && changedEntries.every((value) => owned.has(value)))
    return {
      ok: true,
      spots: placed.filter((range) => range.spot).map(({ start, end }) => ({ start, end })),
    };
  // Say which shared values changed, when they are all that is wrong.
  if (!changedEntries.every((value) => owned.has(value) || shared.includes(value)))
    return { ok: false, shared: [] };
  const names = changedEntries.filter((value) => !owned.has(value)).map((value) => value.names[0]!);
  if (!placed) {
    const ranged = shared.filter((value) => value.range);
    const opened = merged(old, [
      ...open,
      ...ranged.map((value) => ({ ...value.range!, spot: false })),
    ]);
    const wider = ranged.length ? lineUp(old, next, opened, start) : null;
    if (!wider) return { ok: false, shared: [] };
    for (const [index, range] of opened.entries()) {
      const now = wider[index]!;
      if (before.slice(range.start, range.end) === after.slice(now.start, now.end)) continue;
      names.push(
        ...ranged
          .filter((value) => value.range!.start === range.start && value.range!.end === range.end)
          .flatMap((value) => value.names),
      );
    }
  }
  return { ok: false, shared: names };
}

/** The page's text outside the spots and what belongs to them. */
export function outsidePageSpots(source: string, spots: readonly Range[]): string {
  const syntax = readPageSyntax(source);
  if (!syntax) return source;
  const { entries, end } = pageData(source);
  const { open, owned } = openRanges(syntax, spots, pageValues(syntax, Object.keys(entries)));
  const kept = new Set([...owned].flatMap((value) => (value.range ? [] : value.names)));
  let out = JSON.stringify(Object.entries(entries).filter(([id]) => !kept.has(id)));
  let from = end;
  for (const range of merged(syntax, open)) {
    out += source.slice(from, range.start);
    from = range.end;
  }
  return out + source.slice(from);
}

/**
 * Where the commented spots stand after the saves since: a save that changed only them moves them
 * along; after any other, each is looked up again by its text, and one that is not found is closed.
 */
export function followPageSpots(versions: readonly string[], spots: readonly Range[]): Range[] {
  let ranges = [...spots];
  for (let index = 1; index < versions.length && ranges.length; index++) {
    const [before, after] = [versions[index - 1]!, versions[index]!];
    const edit = checkPageEdit(before, after, ranges);
    if (edit.ok) {
      ranges = edit.spots;
      continue;
    }
    const old = pageSourceMarks(before);
    const now = pageSourceMarks(after);
    ranges = ranges.flatMap(({ start, end }) => {
      const mark = old.find((known) => known.start === start && known.end === end);
      const found = mark && findPageSpot(now, mark);
      return found ? [{ start: found.start, end: found.end }] : [];
    });
  }
  return ranges;
}

/** Every place of a page a comment can point at; none when the source does not parse. */
export function pageSourceMarks(source: string): PageMark[] {
  const syntax = readPageSyntax(source);
  return syntax ? sourceMarks(syntax) : [];
}
