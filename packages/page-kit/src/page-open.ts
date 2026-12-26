import type { Node, Range } from "./page-source.js";
import { rangeOf } from "./page-source.js";
import type { Copies, PageValues } from "./page-values.js";
import { propertyKey } from "./page-values.js";

/**
 * A commented place. With `repeat` it is one copy of a block drawn from a list, and what belongs
 * to it are its `entries` there: one, unless an earlier save removed or split it.
 */
export type PagePlace = Range & { repeat?: number; entries?: number };

/** The list entries that a commented copy is drawn from. */
type CommentedEntries = { copies: Copies; from: number; to: number };

/** A page with what its commented places may change. */
export type OpenPage = {
  values: PageValues;
  /** Commented code and the commented entries of lists. */
  ranges: Range[];
  entries: ReadonlyMap<PagePlace, CommentedEntries>;
  isOpen: (node: Node) => boolean;
  /** Whether only the commented places read a value; undefined for a node that is not one. */
  ownership: (node: Node) => "owned" | "unread" | "shared" | undefined;
};

export const covers = (range: Range, { start, end }: Pick<Node, "start" | "end">) =>
  range.start < range.end && range.start <= start! && range.end >= end!;

const isList = (node: Node) =>
  node.type === "ObjectProperty" &&
  node.value.type === "ObjectExpression" &&
  node.value.properties.some((item) => propertyKey(item) === "collection");

function openRanges(values: PageValues, ranges: Range[]) {
  const { parents, data } = values.tree;
  const known = new Map<Node, ReturnType<OpenPage["ownership"]>>();
  function ownership(node: Node) {
    if (known.has(node)) return known.get(node);
    const uses = values.usesOf(node);
    // Asked again while it is worked out: values that only read each other belong to no place.
    known.set(node, uses && "shared");
    if (!uses) return undefined;
    // A list nothing reads by name may still be shown through another one that links to it.
    const linked = !uses.length && parents.get(node) === data && isList(node);
    if (!linked && uses.every(isOpen)) known.set(node, uses.length ? "owned" : "unread");
    return known.get(node);
  }
  function isOpen(node: Node): boolean {
    for (let at: Node | undefined = node; at; at = parents.get(at)) {
      const here = at;
      if (ranges.some((range) => covers(range, here)) || ownership(here) === "owned") return true;
    }
    return false;
  }
  return { ranges, isOpen, ownership };
}

export function openPage(values: PageValues, places: readonly PagePlace[]): OpenPage {
  const entries = new Map<PagePlace, CommentedEntries>();
  for (const place of places) {
    if (place.repeat === undefined) continue;
    const element = values.tree.elements.find(
      ({ start, end }) => start === place.start && end === place.end,
    );
    const copies = element && values.copiesOf(element);
    const to = place.repeat + (place.entries ?? 1);
    if (copies && to <= copies.entries.length)
      entries.set(place, { copies, from: place.repeat, to });
  }
  const isWhole = (place: PagePlace) => {
    if (place.repeat === undefined) return true;
    const list = entries.get(place)?.copies.list;
    const together = [...entries.values()].filter(({ copies }) => copies.list === list);
    // Comments on every copy are a comment on the code that draws them.
    return Boolean(
      list?.elements.every((_, index) =>
        together.some(({ from, to }) => from <= index && index < to),
      ),
    );
  };
  const code = places.filter(isWhole).map(({ start, end }) => ({ start, end }));
  const { isOpen } = openRanges(values, code);
  // A list that another part of the page draws too is closed, also for one entry.
  for (const [place, { copies }] of entries)
    if (copies.others.some((use) => !use.length && !isOpen(use.node))) entries.delete(place);
  const own = [...entries.values()].flatMap(({ copies, from, to }) =>
    copies.entries.slice(from, to).map(rangeOf),
  );
  return { values, entries, ...openRanges(values, [...code, ...own]) };
}
