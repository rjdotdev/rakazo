import type { Node, Range } from "./page-source.js";
import { elementName, rangeOf } from "./page-source.js";
import type { Copies, PageValues } from "./page-values.js";
import { isFunction, propertyKey, returned } from "./page-values.js";

/**
 * A commented place. With `repeat` it is one of several copies of a block, and what belongs to it
 * are the list entries it is drawn from: the one with the fingerprint `copy`, or, once a save was
 * followed, whatever stands in the range `entries` now.
 */
export type PagePlace = Range & { repeat?: number; copy?: string; entries?: Range };

/** The list entries that a commented copy is drawn from. */
type CommentedEntries = { copies: Copies; at: Range };

/** A page with what its commented places may change. */
export type OpenPage = {
  values: PageValues;
  /** Commented code and the commented entries of lists. */
  ranges: Range[];
  /** Where each place stands: its own code, and the code around it that draws nothing else. */
  code: { place: PagePlace; range: Range; around?: true }[];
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

/** What code draws: only commented places, something else, or nothing at all. */
type Drawn = "places" | "other" | "nothing";

/** The code around a commented place that draws only commented places, as far out as it goes. */
function around(values: PageValues, ranges: readonly Range[], place: Range): Range {
  const { tree, drawnAt } = values;
  const asked = new Map<Node, Drawn>();
  function drawn(node: Node | null | undefined): Drawn {
    if (!node) return "nothing";
    if (ranges.some((range) => covers(range, node))) return "places";
    const known = asked.get(node);
    if (known) return known;
    // Asked again while it is worked out: code that draws itself is left alone.
    asked.set(node, "other");
    const found = drawnBy(node);
    asked.set(node, found);
    return found;
  }
  function all(nodes: readonly (Node | null | undefined)[]): Drawn {
    const found = new Set(nodes.map(drawn));
    if (found.has("other")) return "other";
    return found.has("places") ? "places" : "nothing";
  }
  function drawnBy(node: Node): Drawn {
    switch (node.type) {
      case "NullLiteral":
      case "BooleanLiteral":
      case "JSXEmptyExpression":
        return "nothing";
      case "JSXText":
        return node.value.trim() || !node.value.includes("\n") ? "other" : "nothing";
      case "JSXExpressionContainer":
        return drawn(node.expression);
      case "JSXAttribute":
        return drawn(node.value);
      case "JSXFragment":
        return all(node.children);
      case "ConditionalExpression":
        return all([node.consequent, node.alternate]);
      case "LogicalExpression":
        return node.operator === "&&" ? drawn(node.right) : all([node.left, node.right]);
      case "JSXElement":
        return elementName(tree, node) ? within(node) : all(node.children);
      default:
        return within(node);
    }
  }
  /** The functions and constants that are drawn at a node and nowhere else. */
  const held = new Map<Node, Node>();
  for (const node of tree.parents.keys()) {
    const holds = isFunction(node) || tree.parents.get(node)?.type === "VariableDeclarator";
    const at = holds ? drawnAt(node) : undefined;
    if (at) held.set(at, node);
  }
  function within(node: Node): Drawn {
    const inside = held.get(node);
    if (!inside) return "other";
    return isFunction(inside) ? all(returned(inside)) : drawn(inside);
  }
  function outward(node: Node): Node | undefined {
    const outer = tree.parents.get(node);
    if (!outer) return undefined;
    if (outer.type === "VariableDeclarator") return outer.id === node ? undefined : drawnAt(node);
    if (outer.type !== "ReturnStatement" && !isFunction(outer)) return outer;
    let fn: Node | undefined = outer;
    while (fn && !isFunction(fn)) fn = tree.parents.get(fn);
    return fn && drawnAt(fn);
  }

  let out = [...tree.parents.keys()].find(
    ({ start, end, type }) => type === "JSXElement" && start === place.start && end === place.end,
  );
  for (let next = out && outward(out); next; next = outward(next)) {
    const here = next;
    // What another comment is on is that one's own.
    if (ranges.some((range) => covers(range, here)) || drawn(here) !== "places") break;
    out = next;
  }
  return out ? rangeOf(out) : place;
}

const isSame = (a: Range, b: Range) => a.start === b.start && a.end === b.end;

export function openPage(values: PageValues, places: readonly PagePlace[]): OpenPage {
  const entries = new Map<PagePlace, CommentedEntries>();
  for (const place of places) {
    if (place.repeat === undefined) continue;
    const element = values.tree.elements.find((node) => isSame(rangeOf(node), place));
    const copies = element && values.copiesOf(element);
    const same = copies?.entries.filter((_, index) => copies.fingerprints[index] === place.copy);
    const at = place.entries ?? (same?.length === 1 ? rangeOf(same[0]!) : undefined);
    if (copies && at) entries.set(place, { copies, at });
  }
  const isWhole = (place: PagePlace) => {
    if (place.repeat === undefined) return true;
    // Comments on every copy are a comment on the code that draws them.
    const together = [...entries].filter(([other]) => isSame(other, place)).map(([, own]) => own);
    return Boolean(
      together[0]?.copies.entries.every((entry) => together.some(({ at }) => covers(at, entry))),
    );
  };
  const whole = places.filter(isWhole);
  const own = whole.map(({ start, end }) => ({ start, end }));
  const code: OpenPage["code"] = whole.flatMap((place, index) => {
    const range = around(values, own, own[index]!);
    const here = { place, range: own[index]! };
    return isSame(range, place) ? [here] : [here, { place, range, around: true as const }];
  });
  const ranges = code.map(({ range }) => range);
  const { isOpen } = openRanges(values, ranges);
  // A list that another part of the page draws too is closed, also for one entry.
  for (const [place, { copies }] of entries)
    if (copies.others.some((use) => !use.length && !isOpen(use.node))) entries.delete(place);
  const commented = [...entries.values()].map(({ at }) => at);
  return { values, entries, code, ...openRanges(values, [...ranges, ...commented]) };
}
