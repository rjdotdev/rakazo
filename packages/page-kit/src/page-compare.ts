import type { OpenPage, PagePlace } from "./page-open.js";
import { covers, openPage } from "./page-open.js";
import type { Node, NodeOf, Range } from "./page-source.js";
import { elementName, nodeFields, rangeOf } from "./page-source.js";
import type { PageValues } from "./page-values.js";
import { bindingNames, hidesProperties, propertyKey } from "./page-values.js";

/** Something outside the commented places that would change, or that new code was `added` to. */
export type PageProblem = { node: Node; page: OpenPage; added?: Range & { source: string } };

type Item =
  | (Range & { kind: "node"; node: Node })
  | (Range & { kind: "word"; text: string })
  | (Range & { kind: "space" });
/** A place in a list that may hold anything now; `one` when it has to stay one entry. */
type Slot<T = unknown> = { kind: "slot"; at: Commented[]; was: T[]; one?: boolean };
type Commented = OpenPage["code"][number];
type Moved = [place: PagePlace, now: Partial<PagePlace>];

/** How many problems are explained; past that a comparison stops looking for more. */
export const PROBLEMS_MAX = 3;

const isSlot = <T>(item: T | Slot<T>): item is Slot<T> => (item as Slot | null)?.kind === "slot";

/** What JSX children draw: words and blocks, without the space React drops between lines. */
function drawnItems(source: string, children: readonly Node[]): Item[] {
  const items: Item[] = [];
  for (const child of children) {
    const { start, end } = rangeOf(child);
    if (child.type !== "JSXText") {
      const value = child.type === "JSXExpressionContainer" ? child.expression : child;
      if (value.type === "JSXEmptyExpression" || value.type === "NullLiteral") continue;
      items.push({ kind: "node", node: value.type === "JSXElement" ? value : child, start, end });
      continue;
    }
    for (const { 0: text, index } of source.slice(start, end).matchAll(/\s+|\S+/g)) {
      const at = { start: start + index, end: start + index + text.length };
      if (text.trim()) items.push({ kind: "word", text, ...at });
      else if ((at.start > start && at.end < end) || !text.includes("\n"))
        if (items.at(-1)?.kind !== "space") items.push({ kind: "space", ...at });
    }
  }
  return items;
}

/** One of several statements, properties or attributes, and the names it goes by. */
type Named = { node: Node; names: string[]; as: string };

function statements(body: readonly Node[]): Named[] {
  return body.flatMap((node): Named[] => {
    if (node.type === "VariableDeclaration")
      return node.declarations.map((item) => ({
        node: item,
        names: bindingNames(item.id),
        as: node.kind,
      }));
    if (node.type === "ImportDeclaration")
      return node.specifiers.map((item) => ({
        node: item,
        names: [item.local.name],
        as: node.source.value,
      }));
    const isNamed = node.type === "FunctionDeclaration" || node.type === "ClassDeclaration";
    return [{ node, names: isNamed && node.id ? [node.id.name] : [], as: node.type }];
  });
}

const properties = (items: readonly Node[]): Named[] =>
  items.map((node) => {
    const key = propertyKey(node);
    return { node, names: key === undefined ? [] : [key], as: node.type };
  });

/** Attributes by name; undefined when their order decides which value wins. */
function attributes(items: readonly Node[]): Named[] | undefined {
  const named = items.map((node) => ({
    node,
    names:
      node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" ? [node.name.name] : [],
    as: node.type,
  }));
  const names = named.flatMap((item) => item.names);
  return new Set(names).size === items.length ? named : undefined;
}

/**
 * Walks two versions of a page side by side. A commented place may have become anything, and so
 * may a value that only the commented places read, in the version that has it. Every other node
 * has to be the same. Gives where each place stands now, or what outside them would change.
 */
export function comparePages(
  before: PageValues,
  after: PageValues,
  places: readonly PagePlace[],
): { places: Map<PagePlace, PagePlace> } | { problems: PageProblem[]; page: OpenPage } {
  const old = openPage(before, places);
  const bare = places.filter((place) => place.start === place.end);
  let moved: Moved[] = [];
  /** Where the code around a place went; counts when the place itself was not found again. */
  let movedAround: Moved[] = [];
  /** New code that has to belong to the places too, known once all of them are found. */
  let asked: { node: Node; wasOwned: boolean }[] = [];
  const problems: PageProblem[] = [];
  const outside = (node: Node, page = old) => {
    problems.push({ node, page });
    return false;
  };
  const extra = (added: Node | Item, to: Node) => {
    const { start, end } = added;
    const { source } = after.tree;
    problems.push({ node: to, page: old, added: { source, start: start!, end: end! } });
    return false;
  };

  /** Forgets what a comparison noted when it fails. */
  function attempt(compare: () => boolean): boolean {
    const [movedBefore, aroundBefore, askedBefore] = [moved, movedAround, asked].map(
      (noted) => noted.length,
    );
    if (compare()) return true;
    moved = moved.slice(0, movedBefore);
    movedAround = movedAround.slice(0, aroundBefore);
    asked = asked.slice(0, askedBefore);
    return false;
  }

  /** What the entries of the old lists that nobody commented on say. */
  let closed: Set<string> | undefined;
  function closedEntries() {
    if (closed) return closed;
    closed = new Set();
    for (const [node, parent] of before.tree.parents)
      if (parent.type === "ArrayExpression" && !old.ranges.some((range) => covers(range, node)))
        closed.add(before.tree.source.slice(node.start!, node.end!));
    return closed;
  }
  /** Whether code reads a field that no entry apart from the commented ones has. */
  function readsMissingField(node: Node): boolean {
    const field = after.entryField(node);
    return Boolean(
      field?.entries.every(
        (item) =>
          item.type === "ObjectExpression" &&
          !hidesProperties(item) &&
          (item.properties.every((own) => propertyKey(own) !== field.key) ||
            !closedEntries().has(after.tree.source.slice(item.start!, item.end!))),
      ),
    );
  }
  /** What code comes to in the copies nobody commented on; undefined for nothing at all. */
  function settled(node: Node): Node | undefined {
    if (!old.entries.size) return node;
    if (readsMissingField(node)) return undefined;
    if (node.type === "LogicalExpression" && !settled(node.left))
      return node.operator === "&&" ? undefined : settled(node.right);
    if (node.type === "ConditionalExpression" && !settled(node.test))
      return settled(node.alternate);
    if (node.type === "JSXExpressionContainer") {
      const value = settled(node.expression);
      if (!value || value === node.expression) return value && node;
      const bareValue = value.type === "JSXElement" || value.type === "StringLiteral";
      return bareValue ? value : ({ ...node, expression: value } as Node);
    }
    return node;
  }

  /**
   * Finds the kept items of a list again, in order, with whatever each slot between them holds
   * now. The first place an item fits is always right: a slot takes everything up to it.
   */
  function lineUp<T>(
    items: readonly (T | Slot<T>)[],
    now: readonly T[],
    equal: (item: T, other: T) => boolean,
  ): Map<Slot<T>, [number, number]> | undefined {
    const found = new Map<Slot<T>, [number, number]>();
    const fits = (part: readonly (T | Slot<T>)[], at: number) =>
      at >= 0 &&
      at + part.length <= now.length &&
      part.every((item, index) => isSlot(item) || equal(item, now[at + index]!));
    const wide = items.flatMap((item, index) => (isSlot(item) && !item.one ? [index] : []));
    let at = 0;
    for (const [index, start] of [-1, ...wide].entries()) {
      const isLast = index === wide.length;
      const part = items.slice(start + 1, isLast ? undefined : wide[index]);
      const end = now.length - part.length;
      let next = isLast ? end : at;
      if (index === 0 && next !== 0) return undefined;
      while (!attempt(() => next >= at && fits(part, next)))
        if (index === 0 || isLast || ++next > end) return undefined;
      if (start >= 0) found.set(items[start] as Slot<T>, [at, next]);
      for (const [offset, item] of part.entries())
        if (isSlot(item)) found.set(item, [next + offset, next + offset + 1]);
      at = next + part.length;
    }
    return found;
  }

  const matches = (item: Item, other: Item) =>
    item.kind === "node"
      ? other.kind === "node" && attempt(() => same(item.node, other.node))
      : item.kind === other.kind &&
        (item.kind === "space" || item.text === (other as typeof item).text);

  /** Notes the first change in each stretch between blocks that are still the same. */
  function tellChildren(parent: Node, items: readonly (Item | Slot<Item>)[], now: readonly Item[]) {
    // On a long page, comparing the code of blocks is far quicker than walking both.
    const codeOf = ({ tree }: PageValues, { start, end }: Item) =>
      tree.source.slice(start, end).replace(/\s+/g, "");
    const codes = now.map((item) => codeOf(after, item));
    let from = 0;
    let open = false;
    let gone: Item | undefined;
    const tell = (to: number) => {
      const added = now.slice(from, to).filter((item) => item.kind !== "space");
      const nameOf = (page: PageValues, node: Node) =>
        node.type === "JSXElement" ? elementName(page.tree, node) : node.type;
      const lost = gone;
      const twin =
        lost?.kind === "node" &&
        added.find(
          (item) => item.kind === "node" && nameOf(after, item.node) === nameOf(before, lost.node),
        );
      if (twin && twin.kind === "node") same(lost.node, twin.node, true);
      else if (lost) outside(lost.kind === "node" ? lost.node : parent);
      else if (added[0] && !open) extra(added[0], parent);
    };
    for (const item of items) {
      if (problems.length >= PROBLEMS_MAX) return;
      if (item.kind === "space") continue;
      if (item.kind === "slot") {
        open = true;
        continue;
      }
      const code = codeOf(before, item);
      const holdsPlace = old.entries.size > 0 || old.ranges.some((range) => covers(item, range));
      const at = now.findIndex(
        (other, index) =>
          index >= from && (holdsPlace ? matches(item, other) : codes[index] === code),
      );
      if (at < 0) gone ??= item;
      else {
        tell(at);
        from = at + 1;
        open = false;
        gone = undefined;
      }
    }
    tell(now.length);
  }

  function sameChildren(
    parent: Node,
    from: readonly Node[],
    to: readonly Node[],
    [start, end]: [number, number],
    nowStart: number,
    tell: boolean,
  ) {
    const items: (Item | Slot<Item>)[] = [];
    const open = (at: Commented[], was: Item[] = []) => {
      if ((items.at(-1) as Item | undefined)?.kind === "space") items.pop();
      const last = items.at(-1);
      if (last?.kind === "slot") {
        last.at.push(...at);
        last.was.push(...was);
      } else items.push({ kind: "slot", at, was });
    };
    // A place that an earlier save left empty stands between two blocks.
    const empty = bare.filter(
      (place) =>
        place.start >= start &&
        place.start <= end &&
        !from.some((child) => child.type !== "JSXText" && covers(rangeOf(child), place)),
    );
    for (const item of drawnItems(before.tree.source, from)) {
      const here = empty.filter((place) => place.start <= item.start);
      if (here.length) open(empty.splice(0, here.length).map(alone));
      const inside = commentsAt((range) => covers(range, item));
      if (inside.length) open(inside, [item]);
      else if (item.kind !== "space" || items.at(-1)?.kind !== "slot") items.push(item);
    }
    if (empty.length) open(empty.map(alone));
    const now = drawnItems(after.tree.source, to).flatMap((item): Item[] => {
      if (item.kind !== "node") return [item];
      const node = settled(item.node);
      return node ? [{ ...item, node }] : [];
    });
    const found = lineUp<Item>(items, now, matches);
    if (!found) {
      if (tell) tellChildren(parent, items, now);
      return false;
    }
    for (const [slot, [first, last]] of found) {
      const drawn = now.slice(first, last).filter((item) => item.kind !== "space");
      const edge = now[first - 1]?.end ?? nowStart;
      const range = { start: drawn[0]?.start ?? edge, end: drawn.at(-1)?.end ?? edge };
      // Several commented blocks in a row keep one each while there are as many of them.
      const blocks = slot.was.flatMap((item) => (item.kind === "node" ? [item.node] : []));
      const nodes = drawn.flatMap((item) => (item.kind === "node" ? [item.node] : []));
      const own = nodes.length === drawn.length && nodes.length === blocks.length;
      for (const at of slot.at) {
        const index = blocks.findIndex((node) => covers(at.range, node));
        if (own && index >= 0) land(at, blocks[index]!, nodes[index]!);
        else (at.around ? movedAround : moved).push([at.place, range]);
      }
    }
    return true;
  }

  function sameList(a: NodeOf<"ArrayExpression">, b: NodeOf<"ArrayExpression">, tell: boolean) {
    const inList = ({ start, end }: Range) => a.start! < start && end < a.end!;
    const drawn = [...old.entries].filter(
      ([, { copies, at }]) => copies.lists.includes(a) && inList(at),
    );
    const one = drawn.some(([, { copies }]) =>
      copies.others.some((use) => use.length && !old.isOpen(use.node)),
    );
    const items = a.elements.flatMap((item, index): (Node | null | Slot<Node | null>)[] => {
      const slot = (keep: (at: Range) => boolean, was: Node[]): Slot<Node | null>[] => {
        const places = drawn.filter(([, { at }]) => keep(at)).map(([place]) => alone(place));
        return places.length ? [{ kind: "slot", at: places, was, one }] : [];
      };
      // An entry that an earlier save removed left its place between two others.
      const gone = slot(
        ({ start, end }) =>
          start === end &&
          start <= (item?.start ?? 0) &&
          start > (a.elements[index - 1]?.end ?? a.start!),
        [],
      );
      if (!item) return [...gone, item];
      const code = commentsAt((range) => covers(range, item));
      const here = code.length
        ? [{ kind: "slot" as const, at: code, was: [item] }]
        : slot((at) => covers(at, item), [item]);
      return [...gone, ...(here.length ? here : [item])];
    });
    const end = a.elements.at(-1)?.end ?? a.start!;
    const last = drawn.filter(([, { at }]) => at.start === at.end && at.start >= end);
    if (last.length) items.push({ kind: "slot", at: last.map(([place]) => alone(place)), was: [] });
    const equal = (item: Node | null, other: Node | null) =>
      item === other || Boolean(item && other && attempt(() => same(item, other)));
    const found = lineUp<Node | null>(items, b.elements, equal);
    if (!found) {
      if (!tell) return false;
      const at = items.findIndex(
        (item, index) => !isSlot(item) && !equal(item, b.elements[index] ?? null),
      );
      const item = items[at];
      const other = b.elements[at];
      return item && other && !isSlot(item) && item.type === other.type
        ? same(item, other, true)
        : outside(a);
    }
    const spans = new Map<Commented, Range>();
    for (const [slot, [from, to]] of found) {
      const nodes = b.elements.slice(from, to);
      const edge = b.elements[from - 1]?.end ?? b.start! + 1;
      const [start, stop] = [nodes[0]?.start ?? edge, nodes.at(-1)?.end ?? edge];
      for (const at of slot.at) {
        const span = spans.get(at) ?? { start, end: stop };
        spans.set(at, { start: Math.min(span.start, start), end: Math.max(span.end, stop) });
      }
    }
    for (const [{ place, around }, range] of spans)
      (around ? movedAround : moved).push([
        place,
        old.entries.has(place) && inList(old.entries.get(place)!.at) ? { entries: range } : range,
      ]);
    return true;
  }

  function sameNamed(parent: Node, from: readonly Named[], to: readonly Named[], tell: boolean) {
    const taken = new Set<number>();
    let last = -1;
    let isSame = true;
    for (const item of from) {
      const at = to.findIndex(
        (other, index) =>
          index > last &&
          other.as === item.as &&
          (item.names.some((name) => other.names.includes(name)) ||
            (!item.names.length && !other.names.length)),
      );
      const owned = old.ownership(item.node);
      const isFree = owned === "owned" || owned === "unread";
      const now = to[at]?.node;
      if (now) {
        taken.add(at);
        last = at;
        if (attempt(() => same(item.node, now))) continue;
        if (isFree) asked.push({ node: now, wasOwned: owned === "owned" });
      }
      if (isFree) continue;
      if (!tell) return false;
      isSame = now ? same(item.node, now, true) : outside(item.node);
    }
    for (const [index, { node }] of to.entries()) {
      if (taken.has(index)) continue;
      // A field taken out of the entry that a block is drawn from, which only the commented has.
      const value = node.type === "ObjectProperty" ? node.value : node;
      if (parent.type === "ObjectPattern" && !settled(value)) continue;
      if (after.usesOf(node)) asked.push({ node, wasOwned: false });
      else if (tell) isSame = extra(node, parent);
      else return false;
    }
    return isSame;
  }

  function sameAttributes(
    parent: Node,
    from: readonly Node[],
    given: readonly Node[],
    tell: boolean,
  ) {
    const to = given.filter(
      (item) => item.type !== "JSXAttribute" || !item.value || settled(item.value),
    );
    const named = attributes(from);
    const now = attributes(to);
    if (!named || !now) return sameNodes(from, to, tell);
    let isSame = true;
    for (const { node, names } of named) {
      const at = now.findIndex((item) => item.names[0] === names[0]);
      const code = commentsAt((range) => covers(range, node));
      if (code.length) {
        const held = at < 0 ? undefined : now.splice(at, 1)[0]!.node;
        const edge = given.at(-1)?.end ?? after.tree.source.length;
        for (const own of code)
          if (held) land(own, node, held);
          else (own.around ? movedAround : moved).push([own.place, { start: edge, end: edge }]);
        continue;
      }
      const other = at < 0 ? undefined : now.splice(at, 1)[0]!.node;
      if (other ? same(node, other, tell) : tell && outside(node)) continue;
      isSame = false;
      if (!tell) return false;
    }
    if (now[0]) return tell && extra(now[0].node, parent);
    return isSame;
  }

  const sameNodes = (from: readonly Node[], to: readonly Node[], tell: boolean) =>
    from.length === to.length && from.every((item, index) => same(item, to[index]!, tell));

  function sameValue(a: unknown, b: unknown, tell: boolean): boolean {
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((item, index) => sameValue(item, b[index], tell));
    const isNode = (value: unknown): value is Node =>
      typeof (value as Node | null)?.type === "string";
    if (isNode(a) && isNode(b)) return same(a, b, tell);
    // What is left is plain: a name, a number, the text of a template.
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  }

  function sameFields(a: Node, b: Node, tell: boolean, apart: readonly string[] = []) {
    const fields = new Map(nodeFields(b));
    let isSame = true;
    for (const [key, value] of nodeFields(a)) {
      if (apart.includes(key)) continue;
      const count = problems.length;
      if (sameValue(value, fields.get(key), tell)) continue;
      if (!tell) return false;
      isSame = false;
      if (problems.length === count) outside(a);
    }
    return isSame;
  }

  /** The comments that stand somewhere; one on the block itself is not also one around it. */
  function commentsAt(is: (range: Range) => boolean): Commented[] {
    const here = old.code.filter(({ range }) => is(range));
    return here.filter(
      ({ place, around }) => !around || !here.some((at) => at.place === place && !at.around),
    );
  }
  const alone = (place: PagePlace): Commented => ({ place, range: place });
  /** The block inside the condition or fragment around it, when it is the only one there. */
  function innermost(node: Node): Node {
    if (node.type === "JSXExpressionContainer") return innermost(node.expression);
    if (node.type === "LogicalExpression" && node.operator === "&&") return innermost(node.right);
    if (node.type === "ConditionalExpression" && node.alternate.type === "NullLiteral")
      return innermost(node.consequent);
    return node;
  }
  /** Notes where a commented place stands now that `node` took the place of `was`. */
  function land({ place, around }: Commented, was: Node, node: Node) {
    if (!around) moved.push([place, rangeOf(node)]);
    // With the code around it unchanged, the place itself is found inside.
    else if (!attempt(() => sameNode(was, node, false)))
      movedAround.push([place, rangeOf(innermost(node))]);
  }

  /** With `tell`, everything that differs is noted instead of stopping at the first. */
  function same(a: Node, given: Node, tell = false): boolean {
    const here = commentsAt(({ start, end }) => start === a.start && end === a.end);
    for (const at of here) land(at, a, given);
    return here.length > 0 || sameNode(a, given, tell);
  }
  function sameNode(a: Node, given: Node, tell: boolean): boolean {
    const b = settled(given);
    if (!b || a.type !== b.type) return tell && outside(a);
    switch (a.type) {
      case "JSXElement": {
        const { openingElement: now, children } = b as typeof a;
        const opening = a.openingElement;
        if (!sameValue(opening.name, now.name, false)) return tell && outside(a);
        const isSame = sameAttributes(a, opening.attributes, now.attributes, tell);
        if (!isSame && !tell) return false;
        const inner: [number, number] = [opening.end!, a.closingElement?.start ?? opening.end!];
        if (!sameChildren(a, a.children, children, inner, now.end!, tell) || !isSame) return false;
        for (const place of old.entries.keys())
          if (place.start === a.start && place.end === a.end) moved.push([place, rangeOf(given)]);
        return true;
      }
      case "JSXFragment": {
        const { openingFragment: now, children } = b as typeof a;
        const inner: [number, number] = [a.openingFragment.end!, a.closingFragment.start!];
        return sameChildren(a, a.children, children, inner, now.end!, tell);
      }
      case "Program":
      case "BlockStatement": {
        const now = b as typeof a;
        const isSame = sameNamed(a, statements(a.body), statements(now.body), tell);
        return sameFields(a, now, tell, ["body"]) && isSame;
      }
      case "VariableDeclaration": {
        const isSame = sameNamed(a, statements([a]), statements([b]), tell);
        return sameFields(a, b, tell, ["declarations"]) && isSame;
      }
      case "ObjectExpression":
      case "ObjectPattern":
        return sameNamed(a, properties(a.properties), properties((b as typeof a).properties), tell);
      case "ArrayExpression":
        return sameList(a, b as typeof a, tell);
      default:
        return sameFields(a, b, tell);
    }
  }

  const compare = (tell: boolean) => {
    // The page's data first, then its code.
    const [from, to] = [before, after].map(({ tree }) => properties(tree.data?.properties ?? []));
    const isSame = sameNamed(before.tree.data ?? before.tree.file.program, from!, to!, tell);
    return same(before.tree.file.program, after.tree.file.program, tell) && isSame;
  };
  if (!attempt(() => compare(false))) {
    compare(true);
    if (!problems.length) outside(before.tree.file.program);
    return { problems, page: old };
  }

  const found = new Map<PagePlace, PagePlace>();
  for (const [place, now] of moved) found.set(place, { ...place, ...found.get(place), ...now });
  for (const [place, now] of movedAround)
    if (!moved.some(([other]) => other === place)) found.set(place, { ...place, ...now });
  for (const place of places) {
    if (found.has(place)) continue;
    // Its block was inside another commented one, or in something only the comments used.
    const outer = [...found].find(([other]) => covers(other, place))?.[1];
    if (outer) found.set(place, { start: outer.start, end: outer.end });
  }
  const now = openPage(after, [...found.values()]);
  const isData = (node: Node) => {
    for (let at: Node | undefined = node; at; at = after.tree.parents.get(at))
      if (at === after.tree.data) return true;
    return false;
  };
  for (const { node, wasOwned } of asked) {
    // Something that nothing reads cannot show, but new code runs all the same.
    const isUnread = now.ownership(node) === "unread" && (wasOwned || isData(node));
    if (!isUnread && !now.isOpen(node)) outside(node, now);
  }
  return problems.length ? { problems, page: old } : { places: found };
}
