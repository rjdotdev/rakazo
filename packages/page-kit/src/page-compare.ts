import type { OpenPage, PagePlace, PageRead } from "./page-open.js";
import { covers, framesOf, isSame, openPage } from "./page-open.js";
import type { Node, NodeOf, Range } from "./page-source.js";
import { elementName, isNode, nodeFields, rangeOf } from "./page-source.js";

/**
 * Something outside the commented places that would change, that new code was `added` to, or that
 * open code `writes` to without having made it.
 */
export type PageProblem = { node: Node; page: OpenPage; added?: Node; writes?: Node };
type Compared = { places: Map<PagePlace, PagePlace> } | { problems: PageProblem[] };

/** A word or a space that JSX draws. */
type Word = Range & { type: "word"; text: string };
type Item = Node | Word | null;
/** Commented items in a row, which may be anything now. */
type Slot = { type: "slot"; spots: Spot[]; was: Item[] };
/** Where a commented place is open: its code, or its entry of a list. */
type Spot = { place: PagePlace; at: Range; isEntry: boolean };

/** How many problems are explained. */
const PROBLEMS_MAX = 3;

const isWord = (item: Item | Slot): item is Word => item?.type === "word";
const isSlot = (item: Item | Slot): item is Slot => item?.type === "slot";

/** What JSX children draw, without the space React drops between lines. */
function drawnItems(source: string, children: readonly Node[]): Item[] {
  return children.flatMap((child): Item[] => {
    if (child.type !== "JSXText") {
      const isEmpty =
        child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression";
      return isEmpty ? [] : [child];
    }
    const { start, end } = rangeOf(child);
    return [...source.slice(start, end).matchAll(/\s+|\S+/g)].flatMap(({ 0: text, index }) => {
      const at = { start: start + index, end: start + index + text.length };
      if (text.trim()) return [{ type: "word" as const, text, ...at }];
      const isEdge = at.start === start || at.end === end;
      return isEdge && text.includes("\n") ? [] : [{ type: "word" as const, text: " ", ...at }];
    });
  });
}

const isData = ({ tree }: PageRead, node: Node) =>
  tree.data !== null && covers(rangeOf(tree.data), node);

/** Statements and properties, each `const` on its own. */
const parts = (body: readonly Node[]) =>
  body.flatMap((node) => {
    if (node.type === "VariableDeclaration")
      return node.declarations.map((item) => ({ node: item as Node, as: node.kind as string }));
    if (node.type === "ImportDeclaration" && node.specifiers.length)
      return node.specifiers.map((item) => ({ node: item as Node, as: node.source.value }));
    return [{ node, as: node.type as string }];
  });

/**
 * Compares two versions of a page. A commented place may have become anything, and so may what only
 * the commented places use, in the version that has it. Every other node has to be the same. Gives
 * where each place stands now, or what else would change.
 */
export function comparePages(
  before: PageRead,
  after: PageRead,
  places: readonly PagePlace[],
): Compared {
  const result = compare(before, after, places);
  if ("places" in result) return result;
  // A block may also be removed together with what holds only it.
  const frames = places.map((place) => framesOf(before, place));
  if (frames.every((frame, index) => frame === places[index])) return result;
  const framed = compare(before, after, frames);
  if ("problems" in framed) return result;
  const found = places.flatMap((place, index): [PagePlace, PagePlace][] => {
    const now = framed.places.get(frames[index]!);
    return now ? [[place, now]] : [];
  });
  const isGone = ([place, { start, end }]: [PagePlace, PagePlace]) =>
    frames[places.indexOf(place)] === place ||
    /^(?:null)?$/.test(after.tree.source.slice(start, end));
  return found.every(isGone) ? { places: new Map(found) } : result;
}

function compare(before: PageRead, after: PageRead, places: readonly PagePlace[]): Compared {
  const old = openPage(before, places);
  let moved: [place: PagePlace, now: Partial<PagePlace>][] = [];
  /** New code that has to belong to the places too, known once all of them are found. */
  let asked: { node: Node; wasOwned: boolean }[] = [];
  const problems: PageProblem[] = [];
  /** Above zero while something is only tried, so a difference is no problem yet. */
  let trying = 0;
  const differs = (node: Node, added?: Node, page = old) => {
    if (!trying && problems.length < PROBLEMS_MAX) problems.push({ node, page, added });
    return false;
  };

  /** Forgets what a comparison noted when it fails. */
  function attempt(compare: () => boolean): boolean {
    const [movedBefore, askedBefore] = [moved.length, asked.length];
    trying++;
    const isKept = compare();
    trying--;
    if (isKept) return true;
    moved = moved.slice(0, movedBefore);
    asked = asked.slice(0, askedBefore);
    return false;
  }

  const spots: Spot[] = [
    ...old.whole.map((place) => ({ place, at: place, isEntry: false })),
    ...[...old.entries].map(([place, { at }]) => ({ place, at, isEntry: true })),
  ];
  const land = ({ place, isEntry }: Spot, now: Range) =>
    moved.push([place, isEntry ? { entries: now } : now]);

  /** A list with a slot for the places in it, also where an earlier save left one empty. */
  function withSlots(parent: Node, items: readonly Item[]): (Item | Slot)[] {
    const out: (Item | Slot)[] = [];
    const open = (here: Spot[], was: Item[]) => {
      if (isWord(out.at(-1) ?? null) && (out.at(-1) as Word).text === " ") out.pop();
      const last = out.at(-1) ?? null;
      if (isSlot(last)) {
        last.spots.push(...here);
        last.was.push(...was);
      } else out.push({ type: "slot", spots: [...here], was });
    };
    const isList = /^(?:JSXElement|JSXFragment|ArrayExpression)$/.test(parent.type);
    const isInside = ({ at }: Spot, node: Item) => at.start > node!.start! && at.start < node!.end!;
    let empty = spots.filter(
      (spot) =>
        isList &&
        spot.at.start === spot.at.end &&
        isInside(spot, parent) &&
        !items.some((item) => item && isInside(spot, item)),
    );
    for (const item of items) {
      const passed = empty.filter(({ at }) => item && at.start <= item.start!);
      if (passed.length) open(passed, []);
      empty = empty.filter((spot) => !passed.includes(spot));
      const here = item ? spots.filter(({ at }) => covers(at, item)) : [];
      if (here.length) open(here, [item]);
      else if (!(item && isWord(item) && item.text === " " && isSlot(out.at(-1) ?? null)))
        out.push(item);
    }
    if (empty.length) open(empty, []);
    return out;
  }

  const equal = (item: Item, now: Item) => {
    if (!item || !now) return item === now;
    if (isWord(item) || isWord(now)) return isWord(item) && isWord(now) && item.text === now.text;
    return attempt(() => same(item, now));
  };

  /**
   * Finds the items of a list again, in order, with whatever each slot between them holds now. The
   * first place where the items after a slot fit is always right: the slot takes all up to it.
   */
  function sameList(
    parent: Node,
    from: readonly Item[],
    now: readonly Item[],
    startOfNow: number,
  ): boolean {
    const items = withSlots(parent, from);
    const slots = items.flatMap((item, index) => (isSlot(item) ? [index] : []));
    const found: [Slot, number, number][] = [];
    let at = 0;
    for (const [index, start] of [-1, ...slots].entries()) {
      const isLast = index === slots.length;
      const run = items.slice(start + 1, slots[index]) as Item[];
      const end = now.length - run.length;
      let next = isLast ? end : at;
      const fits = () =>
        next >= at && next <= end && run.every((item, step) => equal(item, now[next + step]!));
      while (!attempt(fits))
        if (start < 0 || isLast || ++next > end) return explain(parent, items, now);
      if (start < 0 && next !== 0) return explain(parent, items, now);
      if (start >= 0) found.push([items[start] as Slot, at, next]);
      at = next + run.length;
    }
    for (const [slot, first, last] of found) {
      const isBlock = slot.spots.some((spot) => !spot.isEntry);
      // What stands after a block in a list is found by its position.
      if (parent.type === "ArrayExpression" && isBlock && last - first !== slot.was.length)
        return differs(parent);
      settle(slot, now.slice(first, last), now[first - 1]?.end ?? startOfNow);
    }
    return true;
  }

  /** Notes where the places of a slot stand now; `edge` is where it is when nothing is left. */
  function settle(slot: Slot, now: readonly Item[], edge: number) {
    const held = now.filter((item) => !item || !isWord(item) || item.text !== " ");
    const range = { start: held[0]?.start ?? edge, end: held.at(-1)?.end ?? edge };
    // Several commented blocks in a row keep one each while there are as many of them.
    const isEach = held.length === slot.was.length && ![...held, ...slot.was].includes(null);
    for (const spot of slot.spots) {
      const own = held.filter((_, index) => isEach && covers(spot.at, slot.was[index]!));
      land(spot, own.length ? { start: own[0]!.start!, end: own.at(-1)!.end! } : range);
    }
  }

  /** Says which item of a list changed, or what was added to it. */
  function explain(parent: Node, items: readonly (Item | Slot)[], now: readonly Item[]) {
    if (trying) return false;
    const left = [...now];
    const kind = (item: Item, { tree }: PageRead) =>
      item?.type === "JSXElement" ? elementName(tree, item) : item?.type;
    let isLost = false;
    for (const item of items) {
      if (isSlot(item)) continue;
      if (problems.length >= PROBLEMS_MAX) return false;
      const index = left.findIndex((other) => equal(item, other));
      if (index >= 0) left.splice(index, 1);
      else {
        isLost = true;
        const twin =
          item && !isWord(item) && left.find((other) => kind(other, after) === kind(item, before));
        if (!item || isWord(item)) differs(parent);
        else if (!twin || isWord(twin) || same(item, twin)) differs(item);
      }
    }
    if (isLost) return false;
    const added = items.some(isSlot) ? undefined : left.find((item) => item && !isWord(item));
    return differs(parent, added as Node | undefined);
  }

  /** Compares statements or properties, of which those that only the places use may differ. */
  function sameParts(parent: Node, from: readonly Node[], to: readonly Node[]): boolean {
    const now = parts(to);
    const taken = new Set<number>();
    let last = -1;
    let isKept = true;
    for (const { node, as } of parts(from)) {
      const name = before.nameOf(node);
      const at = now.findIndex(
        (item, index) => index > last && item.as === as && after.nameOf(item.node) === name,
      );
      const other = now[at]?.node;
      if (other) {
        taken.add(at);
        last = at;
        if (attempt(() => same(node, other))) continue;
      }
      const owned = old.ownership(node);
      if (owned === "owned" || (owned === "unread" && isData(before, node))) {
        if (other) asked.push({ node: other, wasOwned: owned === "owned" });
        continue;
      }
      isKept = false;
      if (trying) return false;
      if (!other || same(node, other)) differs(node);
    }
    for (const [index, { node }] of now.entries()) {
      if (taken.has(index)) continue;
      if (after.usesOf(node)) asked.push({ node, wasOwned: false });
      else isKept = differs(parent, node);
    }
    return isKept;
  }

  function sameValue(parent: Node, a: unknown, b: unknown, start: number): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return sameList(parent, a, b, start);
    if (isNode(a) && isNode(b)) return same(a, b);
    // What is left is plain: a name, a number, the text of a template.
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || differs(parent);
  }

  function same(a: Node, b: Node): boolean {
    const here = spots.filter(({ at }) => covers(at, a));
    for (const spot of here) land(spot, rangeOf(b));
    if (here.length) return true;
    if (a.type !== b.type) return differs(a);
    const fields = new Map(nodeFields(b));
    const isKept = nodeFields(a).every(([key, value]) => {
      const now = fields.get(key);
      if (key === "body" && Array.isArray(value)) return sameParts(a, value, now as Node[]);
      if (key === "properties") return sameParts(a, value as Node[], now as Node[]);
      if (key !== "children") return sameValue(a, value, now, b.start! + 1);
      const [from, to] = [
        drawnItems(before.tree.source, value as Node[]),
        drawnItems(after.tree.source, now as Node[]),
      ];
      const opening =
        "openingElement" in b ? b.openingElement : (b as NodeOf<"JSXFragment">).openingFragment;
      return sameList(a, from, to, opening.end!);
    });
    if (isKept)
      for (const place of old.entries.keys()) if (isSame(place, a)) moved.push([place, rangeOf(b)]);
    return isKept;
  }

  const [from, to] = [before, after].map(({ tree }) => tree.data?.properties ?? []);
  const { program } = before.tree.file;
  const isSameData = sameParts(before.tree.data ?? program, from!, to!);
  if (!same(program, after.tree.file.program) || !isSameData) return { problems };

  const pieces = new Map<PagePlace, Partial<PagePlace>>();
  for (const [place, now] of moved) pieces.set(place, { ...pieces.get(place), ...now });
  const found = new Map<PagePlace, PagePlace>();
  for (const [place, now] of pieces)
    if (now.start !== undefined && (now.entries || !old.entries.has(place)))
      found.set(place, { ...place, ...now });
  for (const place of places) {
    if (found.has(place)) continue;
    // What is not found whole is now part of the commented block around it.
    const outer = [...found].find(([other]) => covers(other, place))?.[1];
    if (!outer) continue;
    const { start, end } = outer;
    found.set(place, { start, end, repeat: undefined, copy: undefined, entries: undefined });
  }
  const now = openPage(after, [...found.values()]);
  for (const { node, wasOwned } of asked) {
    // Something that nothing uses cannot show, but new code runs all the same.
    const isUnused = now.ownership(node) === "unread" && (wasOwned || isData(after, node));
    if (!isUnused && !now.isOpen(node)) differs(node, undefined, now);
  }
  const known = before.writesOf(old.open()).map(({ key }) => key);
  for (const { node, root, key } of after.writesOf(now.open())) {
    const at = known.indexOf(key);
    if (at >= 0) known.splice(at, 1);
    else if (problems.length < PROBLEMS_MAX)
      problems.push({ node: root ?? node, page: now, writes: node });
  }
  return problems.length ? { problems } : { places: found };
}
