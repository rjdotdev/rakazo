import type { PageSpotPlace } from "@rakazo/core/page-spots";
import { followPageSpot } from "@rakazo/core/page-spots";
import { pageCollectionBindings } from "./compile.js";
import type { PageProblem } from "./page-compare.js";
import { comparePages } from "./page-compare.js";
import { pageMarks } from "./page-marks.js";
import type { OpenPage, PagePlace } from "./page-open.js";
import { covers, openPage } from "./page-open.js";
import type { Node, Range } from "./page-source.js";
import { childNodes, rangeOf, readPageTree } from "./page-source.js";
import type { PageValues } from "./page-values.js";
import { propertyKey, readPageValues } from "./page-values.js";

type PageEditCheck =
  | { ok: true; spots: Range[] }
  | {
      ok: false;
      /** Values that commented and other parts of the page both use. */
      shared: string[];
      /** What else would change: a value by its name, a block by the start of its code. */
      outside: string[];
      /** The code that would change draws every copy of a commented block. */
      copies?: true;
    };

const PROBLEMS_MAX = 3;
const EXCERPT_MAX_LENGTH = 80;
const OWN_VALUES_MAX = 20;

function readValues(source: string): PageValues | null {
  const tree = readPageTree(source);
  return tree && readPageValues(tree);
}

function excerpt(source: string, { start, end }: Range): string {
  const code = source.slice(start, end).replace(/\s+/g, " ").trim();
  return code.length > EXCERPT_MAX_LENGTH ? `${code.slice(0, EXCERPT_MAX_LENGTH)}…` : code;
}

function refusal(problems: readonly PageProblem[], places: readonly PagePlace[]): PageEditCheck {
  const shared = new Set<string>();
  const outside = new Set<string>();
  let isCopies = false;
  const isShared = (page: OpenPage, node: Node) => page.values.usesOf(node)?.some(page.isOpen);
  for (const { node, page, added } of problems) {
    const { tree, usesOf, nameOf } = page.values;
    isCopies ||= places.some((place) => place.repeat !== undefined && covers(place, node));
    let block: Node | undefined;
    let value: Node | undefined = node;
    for (; value && !usesOf(value); value = tree.parents.get(value))
      if (value.type === "JSXElement") block ??= value;
    if (value && isShared(page, value)) shared.add(nameOf(value));
    else if (added) outside.add(excerpt(added.source, added));
    else if (value && !block) outside.add(nameOf(value));
    else outside.add(excerpt(tree.source, rangeOf(block ?? node)));
  }
  return {
    ok: false,
    shared: [...shared].slice(0, PROBLEMS_MAX),
    outside: [...outside].slice(0, PROBLEMS_MAX),
    ...(isCopies ? { copies: true } : {}),
  };
}

/** Whether `after` changes only the commented places of `before`, and where they stand then. */
export function checkPageEdit(
  before: string,
  after: string,
  places: readonly PagePlace[],
): PageEditCheck {
  const old = readValues(before);
  const now = readValues(after);
  if (!old || !now) return { ok: false, shared: [], outside: [] };
  const result = comparePages(old, now, places);
  if ("problems" in result) return refusal(result.problems, places);
  const spots = new Map<string, Range>();
  for (const { start, end } of result.places.values()) spots.set(`${start}:${end}`, { start, end });
  return { ok: true, spots: [...spots.values()] };
}

/** The code and data that only the commented places use, outermost first. */
function ownValues({ values, ranges, ownership }: OpenPage): Node[] {
  const { data, file } = values.tree;
  const found: Node[] = [];
  const pending: Node[] = data ? [file.program, data] : [file.program];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const here = node;
    if (ranges.some((range) => covers(range, here))) continue;
    if (ownership(here) === "owned") found.push(here);
    else pending.push(...childNodes(here).reverse());
  }
  return found;
}

/** The page's text outside the commented places and what belongs to them. */
export function outsidePageSpots(source: string, places: readonly PagePlace[]): string {
  const values = readValues(source);
  if (!values) return source;
  const page = openPage(values, places);
  const cut = [...page.ranges, ...ownValues(page).map(rangeOf)].sort((a, b) => a.start - b.start);
  let out = "";
  let from = 0;
  for (const { start, end } of cut) {
    if (start > from) out += source.slice(from, start);
    from = Math.max(from, end);
  }
  return out + source.slice(from);
}

/** What belongs to the commented places apart from their own code, for the bot to know. */
export function pageSpotValues(source: string, places: readonly PagePlace[]) {
  const values = readValues(source);
  if (!values) return { own: [], entries: new Map<PagePlace, string>() };
  const page = openPage(values, places);
  const entries = new Map(
    [...page.entries].map(([place, { copies, from, to }]) => [
      place,
      from < to ? source.slice(copies.entries[from]!.start!, copies.entries[to - 1]!.end!) : "",
    ]),
  );
  const own = [...new Set(ownValues(page).map(values.nameOf))].filter(Boolean);
  return { own: own.slice(0, OWN_VALUES_MAX), entries };
}

/**
 * Where the page shows each list it declares, by its id there: only in the commented places, also
 * outside them, or nowhere by name, though a list that links to it may still show it.
 */
export function pageListUses(source: string, places: readonly PagePlace[]) {
  const uses = new Map<string, "inside" | "outside" | "unread">();
  const values = readValues(source);
  const page = values && openPage(values, places);
  for (const id of Object.keys(pageCollectionBindings(source))) {
    const entry = values?.tree.data?.properties.findLast((item) => propertyKey(item) === id);
    const reads = entry && values?.usesOf(entry);
    if (!page || !reads) uses.set(id, "outside");
    else if (!reads.length) uses.set(id, "unread");
    else uses.set(id, reads.every(page.isOpen) ? "inside" : "outside");
  }
  return uses;
}

/**
 * Where the commented places stand after the saves since. A save that changed only them moves them
 * along; after any other, each is looked up again by its text, and one that is not found is gone.
 * What is left keeps whatever else it carries.
 */
export function followPageSpots<T extends PagePlace & { copy?: string }>(
  versions: readonly string[],
  places: readonly T[],
): T[] {
  let current = [...places];
  for (let index = 1; index < versions.length && current.length; index++) {
    const old = readValues(versions[index - 1]!);
    const now = readValues(versions[index]!);
    if (!old || !now) return [];
    const result = comparePages(old, now, current);
    const marks = "problems" in result ? pageMarks(now) : [];
    const before = "problems" in result ? pageMarks(old) : [];
    current = current.flatMap((place) => {
      if ("places" in result) {
        const moved = result.places.get(place);
        return moved ? [{ ...place, repeat: undefined, entries: undefined, ...moved }] : [];
      }
      const mark = before.find(({ start, end }) => start === place.start && end === place.end);
      // One that an earlier save split or emptied has no text of its own to look for.
      if (!mark || (place.entries ?? 1) !== 1) return [];
      const copy = mark.copies?.[place.repeat ?? 0];
      const spot: PageSpotPlace = { ...place, hash: mark.hash, ...(copy ? { copy } : {}) };
      const found = followPageSpot(marks, spot);
      return found ? [{ ...place, start: found.start, end: found.end, repeat: found.repeat }] : [];
    });
  }
  return current;
}
