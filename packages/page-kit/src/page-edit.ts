import { setImmediate } from "node:timers/promises";
import type { PageSpotPlace } from "@rakazo/core/page-spots";
import { followPageSpot } from "@rakazo/core/page-spots";
import { pageCollectionBindings } from "./compile.js";
import type { PageProblem } from "./page-compare.js";
import { comparePages } from "./page-compare.js";
import { pageMarks } from "./page-marks.js";
import { propertyKey } from "./page-names.js";
import type { OpenPage, PagePlace, PageRead } from "./page-open.js";
import { covers, isSame, openPage, readPage } from "./page-open.js";
import type { Node, Range } from "./page-source.js";
import { rangeOf } from "./page-source.js";

type PageEditCheck =
  | { ok: true }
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

/**
 * Runs a reading of the page. One that fails or takes too long leaves nothing known to be the
 * user's to change, so the bot asks.
 */
async function orElse<T>(work: () => Promise<T>, fallback: () => T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback();
  }
}

const UNKNOWN: PageEditCheck = { ok: false, shared: [], outside: [] };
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
  // What belongs to a card whose entry is not known cannot be told, whatever changed.
  const isUnknown = places.some((place) => !whole.includes(place) && !entries.has(place));
  let copies: "entry" | "unknown" | undefined = isUnknown ? "unknown" : undefined;
  for (const { node, page, added, writes } of problems) {
    const { tree, usesOf, nameOf } = page.read;
    if (writes) {
      inPlace.add(excerpt(tree.source, rangeOf(writes)));
      if (usesOf(node)?.length) shared.add(nameOf(node));
      continue;
    }
    for (const place of places)
      if (!whole.includes(place) && covers(place, node)) copies ??= "entry";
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

/** Whether `after` changes only the commented places of `before`. */
export const checkPageEdit = (
  before: string,
  after: string,
  places: readonly PagePlace[],
): Promise<PageEditCheck> =>
  orElse(
    async () => {
      const old = await readPage(before);
      const now = await readPage(after);
      if (!old || !now) return UNKNOWN;
      const result = comparePages(old, now, places);
      if ("problems" in result)
        return refusal(result.problems, after, openPage(old, places), places);
      return { ok: true };
    },
    () => UNKNOWN,
  );

/** The code and data that only the commented places use, outermost first. */
const ownValues = ({ ranges, open }: OpenPage) =>
  open().filter((node) => !ranges.some((range) => covers(range, node)));

/** The page's text outside the commented places and what belongs to them. */
export const outsidePageSpots = (source: string, places: readonly PagePlace[]): Promise<string> =>
  orElse(
    async () => {
      const read = await readPage(source);
      if (!read) return source;
      const page = openPage(read, places);
      const cut = [...page.ranges, ...ownValues(page).map(rangeOf)].sort(
        (a, b) => a.start - b.start,
      );
      let out = "";
      let from = 0;
      for (const { start, end } of cut) {
        if (start > from) out += source.slice(from, start);
        from = Math.max(from, end);
      }
      return out + source.slice(from);
    },
    () => source,
  );

const noValues = () => ({ own: [] as string[], entries: new Map<PagePlace, string>() });

/** What belongs to the commented places apart from their own code, for the bot to know. */
export const pageSpotValues = (source: string, places: readonly PagePlace[]) =>
  orElse(async () => {
    const read = await readPage(source);
    if (!read) return noValues();
    const page = openPage(read, places);
    const entries = new Map(
      [...page.entries].map(([place, { at }]) => [place, source.slice(at.start, at.end)]),
    );
    const own = [...new Set(ownValues(page).map(read.nameOf))].filter(Boolean);
    return { own: own.slice(0, OWN_VALUES_MAX), entries };
  }, noValues);

type ListUse = "inside" | "outside" | "unread";

/**
 * Where the page shows each list it declares, by its id there: only in the commented places, also
 * outside them, or nowhere by name, though a list that links to it may still show it.
 */
export const pageListUses = (source: string, places: readonly PagePlace[]) => {
  const ids = Object.keys(pageCollectionBindings(source));
  const usesOf = (use: (id: string) => ListUse) => new Map(ids.map((id) => [id, use(id)]));
  return orElse(
    async () => {
      const read = await readPage(source);
      if (!read) return usesOf(() => "outside");
      const page = openPage(read, places);
      const open = page.open();
      // Records it hands on or adds up may be shown anywhere.
      const isTaken = read.handsOn(open, page.isOpen) || read.writesOf(open).length > 0;
      return usesOf((id) => {
        const entry = read.tree.data?.properties.findLast((item) => propertyKey(item) === id);
        // Whether a list is still loading says nothing about its records.
        const reads = entry && read.usesOf(entry, "status");
        if (reads && !reads.length) return "unread";
        return reads?.every(page.isOpen) && !isTaken ? "inside" : "outside";
      });
    },
    () => usesOf(() => "outside"),
  );
};

/**
 * Where the commented places stand after the saves since. A save that changed only them moves them
 * along; after any other, each is looked up again by its text, and one that is not found is gone.
 * What is left keeps whatever else it carries.
 */
export const followPageSpots = <T extends PagePlace>(
  versions: readonly string[],
  places: readonly T[],
): Promise<T[]> =>
  orElse(
    async () => {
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
    },
    // Places that are still there, but open nothing.
    () =>
      places.map((place) => ({ ...place, start: 0, end: 0, copy: undefined, entries: undefined })),
  );

/** The fingerprint of the one entry in a followed range. */
function entryCopy(read: PageRead, place: PagePlace): string | undefined {
  const element = read.tree.elements.find((node) => isSame(place, node));
  const cards = element && read.cardsOf(element);
  const own = cards?.fingerprints.filter((_, index) =>
    covers(place.entries!, cards.entries[index]!),
  );
  return own?.length === 1 ? own[0] : undefined;
}
