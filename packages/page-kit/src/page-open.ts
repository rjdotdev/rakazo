import type { Cards, PageCards } from "./page-cards.js";
import { readPageCards } from "./page-cards.js";
import type { PageNames } from "./page-names.js";
import { propertyValue, readPageNames } from "./page-names.js";
import type { Node, Range } from "./page-source.js";
import { childNodes, elementName, rangeOf, readPageTree } from "./page-source.js";
import type { PageWrites } from "./page-writes.js";
import { readPageWrites } from "./page-writes.js";

/**
 * A commented place. With `copy` it is one card of a list, and what belongs to it is the list
 * entry with that fingerprint, or, once a save was followed, what stands in the range `entries`.
 */
export type PagePlace = Range & { repeat?: number; copy?: string; entries?: Range };

export type PageRead = PageNames & PageWrites & PageCards;

/** A page with what its commented places may change. */
export type OpenPage = {
  read: PageRead;
  /** Commented code and the commented entries of lists. */
  ranges: Range[];
  /** The commented places whose own code is open. */
  whole: readonly PagePlace[];
  entries: ReadonlyMap<PagePlace, { cards: Cards; at: Range }>;
  isOpen: (node: Node) => boolean;
  /** The outermost open code and data, in the order of the source. */
  open: () => Node[];
  /** Whether only the commented places use something named; undefined for a node that is not. */
  ownership: (node: Node) => "owned" | "unread" | "shared" | undefined;
};

export async function readPage(source: string): Promise<PageRead | null> {
  const tree = await readPageTree(source);
  const names = tree && (await readPageNames(tree));
  return names && withCards(names);
}
export function withCards(names: PageNames): PageRead {
  const read = { ...names, ...readPageWrites(names) };
  return { ...read, ...readPageCards(read) };
}

export const covers = (range: Range, { start, end }: Pick<Node, "start" | "end">) =>
  range.start < range.end && range.start <= start! && range.end >= end!;
export const isSame = (a: Range, b: Pick<Node, "start" | "end">) =>
  a.start === b.start && a.end === b.end;

/** Whether something draws nothing: a line break or a comment between blocks. */
const isBlank = (node: Node) =>
  node.type === "JSXText"
    ? !node.value.trim() && node.value.includes("\n")
    : node.type === "JSXExpressionContainer" && node.expression.type === "JSXEmptyExpression";

/** The outermost thing that holds only this block: a fragment, or the one use of its constant. */
export function framesOf({ tree, usesOf, isDrawnOnce }: PageRead, place: PagePlace): PagePlace {
  const { parents, elements } = tree;
  let frame: Node | undefined = elements.find((node) => isSame(place, node));
  if (!frame || place.repeat !== undefined || !isDrawnOnce(frame)) return place;
  for (let outer = parents.get(frame); outer; outer = parents.get(frame)) {
    if (
      (outer.type === "JSXFragment" ||
        (outer.type === "JSXElement" && !elementName(tree, outer))) &&
      outer.children.every((item) => item === frame || isBlank(item))
    )
      frame = outer;
    else if (outer.type === "VariableDeclarator" && outer.id.type === "Identifier") {
      const [use, second] = usesOf(outer) ?? [];
      if (!use || second) break;
      const holder = parents.get(use)!;
      const isChild =
        holder.type === "JSXExpressionContainer" &&
        /^JSX(?:Element|Fragment)$/.test(parents.get(holder)!.type);
      frame = isChild ? holder : use;
    } else break;
  }
  return isSame(place, frame) ? place : rangeOf(frame);
}

export function openPage(read: PageRead, places: readonly PagePlace[]): OpenPage {
  const { parents, data, elements } = read.tree;
  const entries = new Map<PagePlace, { cards: Cards; at: Range }>();
  const whole = places.filter((place) => {
    const element = elements.find((node) => isSame(place, node));
    if (!element || (place.repeat === undefined && read.isDrawnOnce(element))) return true;
    const cards = read.cardsOf(element);
    const same = cards?.entries.filter((_, index) => cards.fingerprints[index] === place.copy);
    const at = place.entries ?? (same?.length === 1 ? rangeOf(same[0]!) : undefined);
    if (cards && at) entries.set(place, { cards, at });
    return false;
  });
  // Comments on every card are a comment on the code that draws them.
  for (const [place, { cards }] of entries) {
    const together = [...entries].filter(([other]) => isSame(other, place));
    if (cards.entries.every((entry) => together.some(([, { at }]) => covers(at, entry))))
      whole.push(place);
  }
  const ranges = [
    ...whole.map(({ start, end }) => ({ start, end })),
    ...[...entries.values()].map(({ at }) => at),
  ];

  const known = new Map<Node, ReturnType<OpenPage["ownership"]>>();
  function ownership(node: Node) {
    if (known.has(node)) return known.get(node);
    const uses = read.usesOf(node);
    // Asked again while it is worked out: names that only use each other belong to no place.
    known.set(node, uses && "shared");
    if (!uses) return undefined;
    // A list nothing uses by name may still be shown through another one that links to it.
    const isLinked =
      !uses.length &&
      parents.get(node) === data &&
      node.type === "ObjectProperty" &&
      propertyValue(node.value, "collection");
    if (!isLinked && uses.every(isOpen)) known.set(node, uses.length ? "owned" : "unread");
    return known.get(node);
  }
  function isOpen(node: Node): boolean {
    for (let at: Node | undefined = node; at; at = parents.get(at)) {
      const here = at;
      if (ranges.some((range) => covers(range, here)) || ownership(here) === "owned") return true;
    }
    return false;
  }
  function open(): Node[] {
    const found: Node[] = [];
    const pending: Node[] = data ? [read.tree.file.program, data] : [read.tree.file.program];
    for (let node = pending.pop(); node; node = pending.pop()) {
      const here = node;
      if (ranges.some((range) => covers(range, here)) || ownership(here) === "owned")
        found.push(here);
      else pending.push(...childNodes(here).reverse());
    }
    return found;
  }
  return { read, ranges, whole, entries, isOpen, open, ownership };
}
