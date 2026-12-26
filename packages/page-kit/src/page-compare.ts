import type { OpenPage, PagePlace } from "./page-open.js";
import { covers, openPage } from "./page-open.js";
import type { Node, NodeOf, Range } from "./page-source.js";
import { elementName, nodeFields, rangeOf } from "./page-source.js";
import type { Copies, PageValues } from "./page-values.js";
import { bindingNames, propertyKey } from "./page-values.js";

/** Something outside the commented places that would change, or that new code was `added` to. */
export type PageProblem = { node: Node; page: OpenPage; added?: Range & { source: string } };

type Item =
  | (Range & { kind: "node"; node: Node })
  | (Range & { kind: "word"; text: string })
  | (Range & { kind: "space" });
/** A place in a list that may hold anything now; `one` when it has to stay one entry. */
type Slot = { kind: "slot"; places: PagePlace[]; one?: boolean };

const isSlot = (item: unknown): item is Slot => (item as Slot | null)?.kind === "slot";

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
): { places: Map<PagePlace, PagePlace> } | { problems: PageProblem[] } {
  const old = openPage(before, places);
  const whole = places.filter((place) => old.ranges.some((range) => covers(range, place)));
  const bare = places.filter((place) => place.start === place.end);
  let moved: [PagePlace, Partial<PagePlace>][] = [];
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
    const [movedBefore, askedBefore] = [moved.length, asked.length];
    if (compare()) return true;
    moved = moved.slice(0, movedBefore);
    asked = asked.slice(0, askedBefore);
    return false;
  }

  /** The function being compared that draws the copies of a commented block, as it is now. */
  let drawing: { now: NodeOf<"ArrowFunctionExpression">; copies: Copies } | undefined;
  /** Whether code reads a field that no entry apart from the commented ones has. */
  function readsMissingField(node: Node): boolean {
    if (!drawing) return false;
    const [entry] = drawing.now.params;
    let key: string | undefined;
    if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      const { object, property } = node;
      if (object.type !== "Identifier" || entry?.type !== "Identifier") return false;
      if (object.name !== entry.name || after.declaredIn(object) !== drawing.now) return false;
      key = !node.computed && property.type === "Identifier" ? property.name : undefined;
    } else if (node.type === "Identifier" && entry?.type === "ObjectPattern") {
      const named = entry.properties.find(
        (item) =>
          item.type === "ObjectProperty" &&
          item.value.type === "Identifier" &&
          item.value.name === node.name,
      );
      if (after.declaredIn(node) === drawing.now) key = named && propertyKey(named);
    }
    return (
      key !== undefined &&
      drawing.copies.entries.every(
        (item) =>
          old.ranges.some((range) => covers(range, item)) ||
          (item.type === "ObjectExpression" &&
            item.properties.every((own) => ![key, undefined].includes(propertyKey(own)))),
      )
    );
  }
  /** What code comes to in the copies nobody commented on; undefined for nothing at all. */
  function settled(node: Node): Node | undefined {
    if (!drawing) return node;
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
    items: readonly (T | Slot)[],
    now: readonly T[],
    equal: (item: T, other: T) => boolean,
  ): Map<Slot, [number, number]> | undefined {
    const found = new Map<Slot, [number, number]>();
    const fits = (part: readonly (T | Slot)[], at: number) =>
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
      if (start >= 0) found.set(items[start] as Slot, [at, next]);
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
  function tellChildren(parent: Node, items: readonly (Item | Slot)[], now: readonly Item[]) {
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
      if (item.kind === "space") continue;
      if (item.kind === "slot") {
        open = true;
        continue;
      }
      const at = now.findIndex((other, index) => index >= from && matches(item, other));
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
    const items: (Item | Slot)[] = [];
    const open = (at: PagePlace[]) => {
      if ((items.at(-1) as Item | undefined)?.kind === "space") items.pop();
      const last = items.at(-1);
      if (isSlot(last)) last.places.push(...at);
      else items.push({ kind: "slot", places: at });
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
      if (here.length) open(empty.splice(0, here.length));
      const inside = whole.filter((place) => covers(place, item));
      if (inside.length) open(inside);
      else if (item.kind !== "space" || !isSlot(items.at(-1))) items.push(item);
    }
    if (empty.length) open(empty);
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
      const blocks = [...new Set(slot.places.map(({ start }) => start))].sort((x, y) => x - y);
      const nodes = drawn.flatMap((item) => (item.kind === "node" ? [item] : []));
      const own = nodes.length === drawn.length && nodes.length === blocks.length;
      for (const place of slot.places)
        moved.push([place, own ? rangeOf(nodes[blocks.indexOf(place.start)]!.node) : range]);
    }
    return true;
  }

  function sameList(a: NodeOf<"ArrayExpression">, b: NodeOf<"ArrayExpression">, tell: boolean) {
    const drawn = [...old.entries].filter(([, { copies }]) => copies.list === a);
    const one = drawn.some(([, { copies }]) =>
      copies.others.some((use) => use.length && !old.isOpen(use.node)),
    );
    const items = a.elements.flatMap((item, index): (Node | null | Slot)[] => {
      const slot = (keep: (from: number, to: number) => boolean): Slot[] => {
        const places = drawn.filter(([, { from, to }]) => keep(from, to)).map(([place]) => place);
        return places.length ? [{ kind: "slot", places, one }] : [];
      };
      const code = whole.filter((place) => item && covers(place, item));
      const here = code.length
        ? [{ kind: "slot" as const, places: code }]
        : slot((from, to) => from <= index && index < to);
      return [
        ...slot((from, to) => from === to && from === index),
        ...(here.length ? here : [item]),
      ];
    });
    const last = drawn.filter(([, { from, to }]) => from === to && from === a.elements.length);
    if (last.length) items.push({ kind: "slot", places: last.map(([place]) => place) });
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
    const spans = new Map<PagePlace, [number, number]>();
    for (const [slot, [from, to]] of found)
      for (const place of slot.places) {
        const span = spans.get(place);
        spans.set(place, span ? [Math.min(span[0], from), Math.max(span[1], to)] : [from, to]);
      }
    for (const [place, [from, to]] of spans) {
      const nodes = b.elements.slice(from, to);
      const edge = b.elements[from - 1]?.end ?? b.start! + 1;
      moved.push([
        place,
        old.entries.has(place)
          ? { repeat: from, entries: to - from }
          : { start: nodes[0]?.start ?? edge, end: nodes.at(-1)?.end ?? edge },
      ]);
    }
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
      if (drawing && after.tree.parents.get(node) === drawing.now.params[0] && !settled(value))
        continue;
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

  /** With `tell`, everything that differs is noted instead of stopping at the first. */
  function same(a: Node, given: Node, tell = false): boolean {
    const here = whole.filter((place) => place.start === a.start && place.end === a.end);
    if (here.length) {
      for (const place of here) moved.push([place, rangeOf(given)]);
      return true;
    }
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
      default: {
        const drawn = [...old.entries.values()].find(({ copies }) => copies.draw === a);
        const outer = drawing;
        if (drawn) drawing = { now: b as NodeOf<"ArrowFunctionExpression">, copies: drawn.copies };
        const isSame = sameFields(a, b, tell);
        drawing = outer;
        return isSame;
      }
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
    return { problems };
  }

  const found = new Map<PagePlace, PagePlace>();
  for (const [place, now] of moved) found.set(place, { ...place, ...found.get(place), ...now });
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
  return problems.length ? { problems } : { places: found };
}
