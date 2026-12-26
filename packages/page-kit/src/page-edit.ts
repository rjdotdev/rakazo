import { setImmediate } from "node:timers/promises";
import type { PageSpotPlace } from "@rakazo/core/page-spots";
import { followPageSpot } from "@rakazo/core/page-spots";
import { pageCollectionBindings } from "./compile.js";
import type { PageProblem } from "./page-compare.js";
import { comparePages } from "./page-compare.js";
import { pageMarks } from "./page-marks.js";
import { isCall, isMember, propertyKey } from "./page-names.js";
import type { OpenPage, PagePlace, PageRead } from "./page-open.js";
import { covers, isSame, openPage, readPage } from "./page-open.js";
import type { Node, Range } from "./page-source.js";
import { childNodes, rangeOf } from "./page-source.js";
import { isFunction } from "./page-writes.js";

type PageEditCheck =
  | { ok: true; spots: Range[] }
  | {
      ok: false;
      /** Values that commented and other parts of the page both use. */
      shared: string[];
      /** What else would change: a value by its name, a block by the start of its code. */
      outside: string[];
      /** The code that would change draws every copy of a commented block; `entry` when the copy's
       * own list entry is known. */
      copies?: "entry" | "unknown";
      /** Code that would change, in place, a value it did not make. */
      inPlace?: string[];
    };

const EXCERPT_MAX_LENGTH = 80;
const OWN_VALUES_MAX = 20;

function excerpt(source: string, { start, end }: Range): string {
  const code = source.slice(start, end).replace(/\s+/g, " ").trim();
  return code.length > EXCERPT_MAX_LENGTH ? `${code.slice(0, EXCERPT_MAX_LENGTH)}…` : code;
}

function refusal(
  problems: readonly PageProblem[],
  after: string,
  { entries, whole }: OpenPage,
  places: readonly PagePlace[],
): PageEditCheck {
  const shared = new Set<string>();
  const outside = new Set<string>();
  const inPlace = new Set<string>();
  let copies: "entry" | "unknown" | undefined;
  for (const { node, page, added, writes } of problems) {
    const { tree, usesOf, nameOf } = page.read;
    if (writes) {
      inPlace.add(excerpt(after, rangeOf(writes)));
      if (usesOf(node)?.length) shared.add(nameOf(node));
      continue;
    }
    for (const place of places)
      if (!whole.includes(place) && covers(place, node))
        copies = copies === "entry" || entries.has(place) ? "entry" : "unknown";
    let block: Node | undefined;
    let value: Node | undefined = node;
    for (; value && !usesOf(value); value = tree.parents.get(value))
      if (value.type === "JSXElement") block ??= value;
    if (value && usesOf(value)?.some(page.isOpen)) shared.add(nameOf(value));
    else if (added) outside.add(excerpt(after, rangeOf(added)));
    else if (value && !block) outside.add(nameOf(value));
    else outside.add(excerpt(tree.source, rangeOf(block ?? node)));
  }
  return {
    ok: false,
    shared: [...shared],
    outside: [...outside],
    ...(copies ? { copies } : {}),
    ...(inPlace.size ? { inPlace: [...inPlace] } : {}),
  };
}

/** Whether `after` changes only the commented places of `before`, and where they stand then. */
export async function checkPageEdit(
  before: string,
  after: string,
  places: readonly PagePlace[],
): Promise<PageEditCheck> {
  const old = await readPage(before);
  const now = await readPage(after);
  if (!old || !now) return { ok: false, shared: [], outside: [] };
  const result = comparePages(old, now, places);
  if ("problems" in result) return refusal(result.problems, after, openPage(old, places), places);
  const spots = new Map<string, Range>();
  for (const { start, end } of result.places.values()) spots.set(`${start}:${end}`, { start, end });
  return { ok: true, spots: [...spots.values()] };
}

/** The code and data that only the commented places use, outermost first. */
const ownValues = ({ ranges, open }: OpenPage) =>
  open().filter((node) => !ranges.some((range) => covers(range, node)));

/** The page's text outside the commented places and what belongs to them. */
export async function outsidePageSpots(
  source: string,
  places: readonly PagePlace[],
): Promise<string> {
  const read = await readPage(source);
  if (!read) return source;
  const page = openPage(read, places);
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
export async function pageSpotValues(source: string, places: readonly PagePlace[]) {
  const read = await readPage(source);
  if (!read) return { own: [], entries: new Map<PagePlace, string>() };
  const page = openPage(read, places);
  const entries = new Map(
    [...page.entries].map(([place, { at }]) => [place, source.slice(at.start, at.end)]),
  );
  const own = [...new Set(ownValues(page).map(read.nameOf))].filter(Boolean);
  return { own: own.slice(0, OWN_VALUES_MAX), entries };
}

/** Whether open code gives an entry of a list it draws to a part outside the commented places. */
function handsRecordsOn(page: OpenPage, code: Node): boolean {
  const { tree, handsOn } = page.read;
  const parent = tree.parents.get(code);
  const isPerEntry =
    parent?.type === "ObjectProperty" || (isCall(parent) && isMember(parent.callee));
  if (isPerEntry && isFunction(code) && handsOn(code, page.isOpen)) return true;
  return childNodes(code).some((node) => handsRecordsOn(page, node));
}

/**
 * Where the page shows each list it declares, by its id there: only in the commented places, also
 * outside them, or nowhere by name, though a list that links to it may still show it.
 */
export async function pageListUses(source: string, places: readonly PagePlace[]) {
  const uses = new Map<string, "inside" | "outside" | "unread">();
  const read = await readPage(source);
  const page = read && openPage(read, places);
  const isPicked = page?.open().some((node) => handsRecordsOn(page, node));
  for (const id of Object.keys(pageCollectionBindings(source))) {
    const entry = read?.tree.data?.properties.findLast((item) => propertyKey(item) === id);
    // Whether a list is still loading says nothing about its records.
    const reads = entry && read?.usesOf(entry, "status");
    if (!page || !reads) uses.set(id, "outside");
    else if (!reads.length) uses.set(id, "unread");
    else uses.set(id, !isPicked && reads.every(page.isOpen) ? "inside" : "outside");
  }
  return uses;
}

/**
 * Where the commented places stand after the saves since. A save that changed only them moves them
 * along; after any other, each is looked up again by its text, and one that is not found is gone.
 * What is left keeps whatever else it carries.
 */
export async function followPageSpots<T extends PagePlace>(
  versions: readonly string[],
  places: readonly T[],
): Promise<T[]> {
  let current = [...places];
  let old = versions.length > 1 ? await readPage(versions[0]!) : null;
  for (const version of versions.slice(1)) {
    if (!current.length) break;
    // Reading a large page takes a while, so other work gets its turn before each.
    await setImmediate();
    const now = await readPage(version);
    if (!old || !now) return [];
    const result = comparePages(old, now, current);
    const marks = "problems" in result ? pageMarks(now) : [];
    const before = "problems" in result ? pageMarks(old) : [];
    current = current.flatMap((place) => {
      if ("places" in result) {
        const moved = result.places.get(place);
        return moved ? [{ ...place, ...moved }] : [];
      }
      const mark = before.find(({ start, end }) => start === place.start && end === place.end);
      if (!mark) return [];
      const copy = place.entries ? entryCopy(old!, place) : place.copy;
      // One that an earlier save split or emptied has no text of its own to look for.
      if (place.entries && !copy) return [];
      const spot: PageSpotPlace = { ...place, hash: mark.hash, copy };
      const found = followPageSpot(marks, spot);
      if (!found) return [];
      const { start, end, repeat } = found;
      return [{ ...place, start, end, repeat, copy, entries: undefined }];
    });
    old = now;
  }
  return current;
}

/** The fingerprint of the one entry in a followed range. */
function entryCopy(read: PageRead, place: PagePlace): string | undefined {
  const element = read.tree.elements.find((node) => isSame(place, node));
  const cards = element && read.cardsOf(element);
  const own = cards?.fingerprints.filter((_, index) =>
    covers(place.entries!, cards.entries[index]!),
  );
  return own?.length === 1 ? own[0] : undefined;
}
