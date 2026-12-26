import type { Binding, NodePath, Scope } from "@babel/traverse";
import { PAGE_KIT_MODULE } from "./components.js";
import { fingerprint } from "./fingerprint.js";
import type { Node, NodeOf, PageTree } from "./page-source.js";
import { childNodes } from "./page-source.js";

/** Loads with the first page read. */
async function loadTraverse() {
  // The package is CommonJS, and what its default import holds depends on who loads it.
  type Traverse = typeof import("@babel/traverse")["default"];
  const { default: loaded }: { default: { default: Traverse } | Traverse } = await import(
    "@babel/traverse"
  );
  return typeof loaded === "function" ? loaded : loaded.default;
}

/** Where a value stands: under a name of the code, or in the page's data, by property. */
type Place = { root: Binding | "data"; path: string[] };
/** One place that reads a value; `length` when it only counts a list's entries. */
type Use = { path: string[]; node: Node; length?: true };

/** Kit names that read an entry of the page's data by the id they are given. */
const READERS = new Set(["useSource", "useCollection", "WidgetPreview"]);
/** What gives a list of the same entries, perhaps fewer and in another order. */
const SAME_ENTRIES = new Set(["filter", "slice", "sort", "toSorted", "reverse", "toReversed"]);
/** Constants, props and lists a value may pass through; code that goes in circles ends there. */
const MAX_HOPS = 40;

/** Every value of a page and what reads it, found by scope and property. */
export type PageValues = {
  tree: PageTree;
  /** What reads a value, apart from the value itself; undefined for a node that is not one. */
  usesOf: (node: Node) => Node[] | undefined;
  /** The entries that draw the copies of an element, and what else reads their lists. */
  copiesOf: (element: Node) => Copies | undefined;
  /** The field of a list entry that code inside its copy reads, and all entries it may be of. */
  entryField: (node: Node) => { entries: Node[]; key: string } | undefined;
  /** The one place that draws what a function returns, or a constant that holds a block. */
  drawnAt: (node: Node) => Node | undefined;
  /** What a value is called when the page is explained. */
  nameOf: (node: Node) => string;
};
export type Copies = {
  lists: NodeOf<"ArrayExpression">[];
  entries: Node[];
  /** Code that gives what an entry says while the page runs, and the fingerprints of all that. */
  says: string;
  fingerprints: string[];
  others: Use[];
};
/** The literals an expression may stand for. */
type Origin = {
  literals: Node[];
  /** A list of the same entries, perhaps fewer and in another order. */
  picked?: true;
  /** The entry a copy is drawn from. */
  entry?: true;
};

const isMember = (
  node: Node | null | undefined,
): node is NodeOf<"MemberExpression"> | NodeOf<"OptionalMemberExpression"> =>
  node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
const isCall = (
  node: Node | null | undefined,
): node is NodeOf<"CallExpression"> | NodeOf<"OptionalCallExpression"> =>
  node?.type === "CallExpression" || node?.type === "OptionalCallExpression";
export const isFunction = (node: Node): node is FunctionNode =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionExpression" ||
  node.type === "FunctionDeclaration";

/** The name a member or property is read by, when the source says it. */
function keyOf(key: Node, computed: boolean): string | undefined {
  if (key.type === "StringLiteral" || key.type === "NumericLiteral") return String(key.value);
  return key.type === "Identifier" && !computed ? key.name : undefined;
}

export function propertyKey(node: Node): string | undefined {
  return node.type === "ObjectProperty" || node.type === "ObjectMethod"
    ? keyOf(node.key, node.computed)
    : undefined;
}

/** An object's own property, the last one when it is written twice. */
function property(object: NodeOf<"ObjectExpression">, key: string) {
  return object.properties.findLast(
    (item): item is NodeOf<"ObjectProperty"> =>
      item.type === "ObjectProperty" && propertyKey(item) === key,
  );
}

const startsWith = (path: readonly string[], start: readonly string[]) =>
  start.every((key, index) => path[index] === key);

/** Null when the names of the page do not add up, which would stop it from loading too. */
export async function readPageValues(tree: PageTree): Promise<PageValues | null> {
  const traverse = await loadTraverse();
  const { data, parents } = tree;
  /** Objects that read themselves through `this`, so no property of theirs stands alone. */
  const whole = new Set<Node>();
  const scopes = new Map<Node, Scope>();
  const extraReads = new Map<Binding, NodePath[]>();
  const dataUses: Use[] = [];
  const readers: NodePath[] = [];
  const isReader = (path: NodePath, name: string): boolean => {
    const binding = path.scope.getBinding(name);
    if (!binding) return READERS.has(name);
    const from = binding.path.node;
    if (binding.path.parent.type !== "ImportDeclaration") return false;
    if (binding.path.parent.source.value !== PAGE_KIT_MODULE) return false;
    if (from.type === "ImportNamespaceSpecifier") return true;
    return from.type === "ImportSpecifier" && READERS.has(keyOf(from.imported, false) ?? "");
  };
  try {
    traverse(tree.file, {
      enter(path) {
        const { node } = path;
        scopes.set(node, path.scope);
        if (node.type === "ThisExpression")
          for (let at = parents.get(node); at; at = parents.get(at))
            if (at.type === "ObjectExpression") whole.add(at);
        if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
        const member = path.parent.type === "JSXMemberExpression" && path.key === "object";
        if (path.parent.type === "JSXClosingElement") return;
        if (member && path.parentPath?.parent.type === "JSXClosingElement") return;
        const read = member || path.isReferencedIdentifier();
        if (!read) return;
        const binding = path.scope.getBinding(node.name);
        if (binding && !binding.referencePaths.includes(path))
          extraReads.set(binding, [...(extraReads.get(binding) ?? []), path]);
        if (isReader(path, node.name)) readers.push(path);
      },
    });
  } catch {
    return null;
  }

  const readsOf = (binding: Binding): NodePath[] => [
    ...binding.referencePaths,
    ...binding.constantViolations,
    ...(extraReads.get(binding) ?? []),
  ];

  const isEntry = (node: Node) => parents.get(parents.get(node)!) === data;
  /** An entry the host refreshes, links or shows elsewhere is read as a whole. */
  const splits = (node: Node): node is NodeOf<"ObjectExpression"> =>
    node.type === "ObjectExpression" &&
    !whole.has(node) &&
    !(data && isEntry(node) && ["live", "widget", "collection"].some((key) => property(node, key)));

  /** One step into a literal; `value` of an entry is what `useSource` gives for its snapshot. */
  function step(node: Node, key: string): [string, Node] | undefined {
    if (node.type === "ArrayExpression") {
      const entry = /^\d+$/.test(key) ? node.elements[Number(key)] : undefined;
      return entry && !node.elements.some((item) => item?.type === "SpreadElement")
        ? [key, entry]
        : undefined;
    }
    if (!splits(node)) return undefined;
    const name =
      data && isEntry(node) && key === "value" && !property(node, "value") ? "snapshot" : key;
    const found = property(node, name);
    return found && [name, found.value];
  }

  /** A path as far as the literal it starts in goes; what lies past that reads all of it. */
  function known(literal: Node | null | undefined, path: readonly string[]) {
    const out: string[] = [];
    let node = literal ?? undefined;
    for (const key of path) {
      const next = node && step(node, key);
      if (!next) return { path: out, node, length: key === "length" };
      out.push(next[0]);
      node = next[1];
    }
    return { path: out, node, length: false };
  }

  type Reading = { path: string[]; node: Node };
  /** What in the end reads the value an expression gives, wherever it is passed on unchanged. */
  function follow(from: NodePath, given: readonly string[], hops = 0): Reading[] {
    const path = [...given];
    const end = [{ path, node: from.node }];
    if (hops > MAX_HOPS) return end;
    let at = from;
    /** Which entry a place in a picked list holds cannot be told, so it reads them all. */
    let picked = false;
    for (;;) {
      const outer = at.parentPath;
      if (!outer) break;
      if (isMember(outer.node) && outer.node.object === at.node) {
        const key = keyOf(outer.node.property, outer.node.computed);
        if (key === undefined) break;
        const call = outer.parentPath;
        if (SAME_ENTRIES.has(key) && isCall(call?.node) && call.node.callee === outer.node) {
          picked = true;
          at = call;
          continue;
        }
        if (!picked) path.push(key);
        at = outer;
        if (picked) break;
        continue;
      }
      const passed = passedOn(outer.node, at.node);
      if (!passed) break;
      picked ||= passed.picked;
      while (at.node !== passed.to) at = at.parentPath!;
    }
    const through = (scope: Scope, name: string, more: readonly string[]) => {
      const binding = scope.getBinding(name);
      return binding ? readsOf(binding).flatMap((read) => follow(read, more, hops + 1)) : [];
    };
    /** Reads by the names a pattern gives the value; a rest or worked out name reads all of it. */
    const byPattern = (scope: Scope, pattern: NodeOf<"ObjectPattern">) =>
      pattern.properties.flatMap((item) => {
        const key = item.type === "ObjectProperty" ? propertyKey(item) : undefined;
        if (item.type !== "ObjectProperty" || key === undefined) return [{ path, node: item }];
        const more = picked ? path : [...path, key];
        return item.value.type === "Identifier"
          ? through(scope, item.value.name, more)
          : [{ path: more, node: item }];
      });
    const declarator = at.parent;
    if (
      declarator?.type === "VariableDeclarator" &&
      declarator.init === at.node &&
      at.parentPath?.parent.type === "VariableDeclaration" &&
      at.parentPath.parent.kind === "const"
    ) {
      // A picked list keeps its name, so what reads it is still known to read all entries.
      const { id } = declarator;
      if (id.type === "Identifier")
        return through(at.scope, id.name, path).map((read) =>
          picked ? { path, node: read.node } : read,
        );
      if (id.type === "ObjectPattern") return byPattern(at.scope, id);
    }
    const reads = propReads(at.node)?.flatMap((read) => follow(read, path, hops + 1));
    if (reads) return reads.map((read) => (picked ? { path, node: read.node } : read));
    return [{ path, node: at.node }];
  }

  /** The expression that gives the same value as one inside it. */
  function passedOn(outer: Node, inner: Node): { to: Node; picked: boolean } | undefined {
    if (outer.type === "ConditionalExpression" && outer.test !== inner)
      return { to: outer, picked: false };
    if (outer.type === "LogicalExpression" && outer.left === inner && isEmptyList(outer.right))
      return { to: outer, picked: false };
    if (outer.type === "SpreadElement") {
      const list = parents.get(outer);
      if (list?.type === "ArrayExpression" && list.elements.length === 1)
        return { to: list, picked: true };
    }
    const call = memoCall(outer.type === "ReturnStatement" ? functionOf(outer) : outer);
    return call && memoized(call) === inner ? { to: call, picked: false } : undefined;
  }
  const isEmptyList = (node: Node) => node.type === "ArrayExpression" && !node.elements.length;
  const memoCall = (fn: Node | undefined) => {
    const call = fn && parents.get(fn);
    return isCall(call) && call.arguments[0] === fn && memoized(call) ? call : undefined;
  };
  /** What a `useMemo` call gives, when it has one answer. */
  function memoized(call: Node): Node | undefined {
    if (!isCall(call)) return undefined;
    const { callee } = call;
    const name = isMember(callee) ? keyOf(callee.property, callee.computed) : nameIn(callee);
    const fn = call.arguments[0];
    if (name !== "useMemo" || !fn || !isInlineFunction(fn)) return undefined;
    const given = returned(fn);
    return given.length === 1 ? given[0] : undefined;
  }
  const nameIn = (node: Node) => (node.type === "Identifier" ? node.name : undefined);

  function functionOf(node: Node): FunctionNode | undefined {
    let at = parents.get(node);
    while (at && !isFunction(at)) at = parents.get(at);
    return at as FunctionNode | undefined;
  }
  const bindingAt = (node: Node, name: string) => scopes.get(node)?.getBinding(name);

  /** The names a function, or a constant that holds one, goes by. */
  function nameOfHeld(node: Node): Binding | undefined {
    const holder = parents.get(node);
    if (node.type === "FunctionDeclaration")
      return node.id ? bindingAt(holder!, node.id.name) : undefined;
    return holder?.type === "VariableDeclarator" && holder.id.type === "Identifier"
      ? bindingAt(holder, holder.id.name)
      : undefined;
  }
  /** The one place a named function or constant is used; undefined for none and for several. */
  function soleUse(node: Node): Node | undefined {
    const binding = nameOfHeld(node);
    const reads = binding?.constant ? readsOf(binding).map((read) => read.node) : [];
    const [only] = reads;
    return reads.length === 1 && parents.get(only!)?.type !== "ExportDefaultDeclaration"
      ? only
      : undefined;
  }
  /** The element of a component used once, or the call of a function called once. */
  function drawnAt(node: Node): Node | undefined {
    const inline = parents.get(node);
    const use = isMapCall(inline) && inline.arguments[0] === node ? node : soleUse(node);
    const holder = use && parents.get(use);
    if (!isFunction(node)) return use;
    if (isMapCall(holder) && holder.arguments[0] === use) return holder;
    if (isCall(holder) && holder.callee === use) return holder;
    return holder?.type === "JSXOpeningElement" ? parents.get(holder) : undefined;
  }
  const isMapCall = (node: Node | undefined): node is NodeOf<"CallExpression"> =>
    isCall(node) &&
    isMember(node.callee) &&
    keyOf(node.callee.property, node.callee.computed) === "map";

  /** What reads a prop handed to a component used once, when all of it can be told. */
  function propReads(value: Node): NodePath[] | undefined {
    const box = parents.get(value);
    const attribute = box?.type === "JSXExpressionContainer" ? parents.get(box) : undefined;
    const opening = attribute && parents.get(attribute);
    if (attribute?.type !== "JSXAttribute" || opening?.type !== "JSXOpeningElement")
      return undefined;
    const fn = componentOf(opening);
    const param = fn?.params[0];
    const readsAt = (name: string) => {
      const binding = fn && bindingAt(fn.body, name);
      return binding && readsOf(binding);
    };
    if (param?.type === "Identifier") {
      const members = readsAt(param.name)?.map((read) => read.parentPath);
      const keys = members?.map((path) =>
        isMember(path?.node) ? keyOf(path.node.property, path.node.computed) : undefined,
      );
      if (!keys || keys.includes(undefined)) return undefined;
      return members!.flatMap((path, index) =>
        path && keys[index] === attribute.name.name ? [path] : [],
      );
    }
    if (param?.type !== "ObjectPattern") return undefined;
    const given = param.properties.filter((item) => propertyKey(item) === attribute.name.name);
    const [only] = given;
    return given.length === 1 && only?.type === "ObjectProperty" && only.value.type === "Identifier"
      ? readsAt(only.value.name)
      : undefined;
  }
  function componentOf({ name }: NodeOf<"JSXOpeningElement">): FunctionNode | undefined {
    const from = name.type === "JSXIdentifier" ? bindingAt(name, name.name)?.path.node : undefined;
    const fn = from?.type === "VariableDeclarator" ? from.init : from;
    return fn && isFunction(fn) && soleUse(fn) === name ? fn : undefined;
  }

  for (const path of readers) {
    let at: NodePath = path;
    const binding = path.scope.getBinding((path.node as NodeOf<"Identifier">).name);
    if (binding?.path.node.type === "ImportNamespaceSpecifier") {
      const outer = path.parentPath!;
      const key = isMember(outer.node)
        ? keyOf(outer.node.property, outer.node.computed)
        : outer.node.type === "JSXMemberExpression"
          ? outer.node.property.name
          : undefined;
      if (key !== undefined && !READERS.has(key)) continue;
      if (key !== undefined) at = outer;
    }
    const outer = at.parentPath!;
    let id: Node | null | undefined;
    if (isCall(outer.node) && outer.node.callee === at.node) id = outer.node.arguments[0];
    else if (outer.node.type === "JSXOpeningElement") {
      const { attributes } = outer.node;
      if (attributes.every((item) => item.type === "JSXAttribute"))
        id = attributes.find((item) => item.name.name === "source")?.value;
      if (id?.type === "JSXExpressionContainer") id = id.expression;
    }
    if (id?.type !== "StringLiteral") {
      // An id worked out while the page runs could be any entry.
      dataUses.push({ path: [], node: at.node });
      continue;
    }
    const entry = id.value;
    for (const { path: keys, node } of isCall(outer.node)
      ? follow(outer, [])
      : [{ path: [], node: outer.node }]) {
      const { path: knownPath, length } = known(data, [entry, ...keys]);
      if (knownPath.length) dataUses.push({ path: knownPath, node, ...(length ? { length } : {}) });
    }
  }
  for (const entry of data?.properties ?? [])
    if (
      entry.type === "ObjectProperty" &&
      entry.value.type === "ObjectExpression" &&
      property(entry.value, "widget")
    )
      // The Home Screen widget shows its entry too, outside the page.
      dataUses.push({ path: [propertyKey(entry) ?? ""], node: tree.file.program });

  const literalOf = (root: Place["root"]): Node | null | undefined => {
    if (root === "data") return data;
    const { node } = root.path;
    return node.type === "VariableDeclarator" && node.id.type === "Identifier"
      ? node.init
      : undefined;
  };
  const uses = new Map<Place["root"], Use[]>([["data", dataUses]]);
  function usesOfRoot(root: Place["root"]): Use[] {
    let found = uses.get(root);
    if (!found && root !== "data") {
      const literal = literalOf(root);
      found = readsOf(root)
        .flatMap((read) => follow(read, []))
        .map(({ path, node }) => {
          const at = known(literal, path);
          return { path: at.path, node, ...(at.length ? { length: true } : {}) };
        });
      uses.set(root, found);
    }
    return found!;
  }

  function placeOf(node: Node): Place | undefined {
    const parent = parents.get(node);
    if (node === data) return { root: "data", path: [] };
    if (!parent) return undefined;
    const own = (name: string): Place | undefined => {
      const root = scopes.get(node)?.getBinding(name);
      return root && { root, path: [] };
    };
    if (parent.type === "VariableDeclarator" && parent.init === node)
      return parent.id.type === "Identifier" ? own(parent.id.name) : undefined;
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier")
      return own(node.id.name);
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
      // Its own scope starts with its parameters, one of which may have the same name.
      const root = scopes.get(parent)?.getBinding(node.id.name);
      return root && { root, path: [] };
    }
    if (
      node.type === "ImportSpecifier" ||
      node.type === "ImportDefaultSpecifier" ||
      node.type === "ImportNamespaceSpecifier"
    )
      return own(node.local.name);
    if (parent.type === "ObjectPattern") {
      const value = node.type === "RestElement" ? node.argument : (node as { value?: Node }).value;
      const name = value?.type === "AssignmentPattern" ? value.left : value;
      return name?.type === "Identifier" ? own(name.name) : undefined;
    }
    if (parent.type === "ObjectProperty" && parent.value === node) return placeOf(parent);
    let key: string | undefined;
    if (parent.type === "ObjectExpression" && splits(parent)) key = propertyKey(node);
    else if (parent.type === "ArrayExpression")
      key = String(parent.elements.indexOf(node as never));
    const outer = key === undefined ? undefined : placeOf(parent);
    return outer && { root: outer.root, path: [...outer.path, key!] };
  }

  const inside = (node: Node, outer: Node) => {
    for (let at: Node | undefined = node; at; at = parents.get(at)) if (at === outer) return true;
    return false;
  };
  function usesAt(node: Node): Use[] | undefined {
    if (node.type === "VariableDeclarator" && node.id.type !== "Identifier") {
      return bindingNames(node.id).flatMap((name) => {
        const binding = scopes.get(node)?.getBinding(name);
        return binding ? usesOfRoot(binding) : [];
      });
    }
    const place = placeOf(node);
    return (
      place &&
      usesOfRoot(place.root).filter(
        ({ path }) => startsWith(path, place.path) || startsWith(place.path, path),
      )
    );
  }
  const usesOf = (node: Node) =>
    usesAt(node)
      ?.map((use) => use.node)
      // A function that calls itself is not used by that.
      .filter((use) => !inside(use, node));

  const dataReads = new Set(readers.map((path) => path.node));
  const origins = new Map<Node, Origin | undefined>();
  /** The literals an expression may stand for, when the source alone says it. */
  function originOf(node: Node): Origin | undefined {
    if (origins.has(node)) return origins.get(node);
    // Asked again while it is worked out: code that goes in circles stands for nothing.
    origins.set(node, undefined);
    const origin = findOrigin(node);
    origins.set(node, origin);
    return origin;
  }
  function stepInto(origin: Origin | undefined, key: string): Origin | undefined {
    if (!origin || origin.picked) return undefined;
    const literals = origin.literals.map((item) => step(item, key)?.[1]);
    return literals.includes(undefined) ? undefined : { literals: literals as Node[] };
  }
  const either = (one: Origin | undefined, other: Origin | undefined): Origin | undefined =>
    one && other && !one.entry && !other.entry
      ? {
          literals: [...new Set([...one.literals, ...other.literals])],
          ...(one.picked || other.picked ? { picked: true } : {}),
        }
      : undefined;
  function findOrigin(node: Node): Origin | undefined {
    if (isMember(node)) {
      const key = keyOf(node.property, node.computed);
      return key === undefined ? undefined : (propOf(node) ?? stepInto(originOf(node.object), key));
    }
    if (node.type === "ConditionalExpression")
      return either(originOf(node.consequent), originOf(node.alternate));
    if (node.type === "LogicalExpression")
      return isEmptyList(node.right) ? originOf(node.left) : undefined;
    if (node.type === "ArrayExpression" && node.elements[0]?.type === "SpreadElement") {
      const all = node.elements.length === 1 ? originOf(node.elements[0].argument) : undefined;
      return all && { ...all, picked: true };
    }
    if (isCall(node)) {
      const { callee } = node;
      const [id] = node.arguments;
      if (dataReads.has(callee)) {
        const entry = id?.type === "StringLiteral" && data ? step(data, id.value)?.[1] : undefined;
        return entry && { literals: [entry] };
      }
      const given = memoized(node);
      if (given) return originOf(given);
      if (!isMember(callee) || !SAME_ENTRIES.has(keyOf(callee.property, callee.computed) ?? ""))
        return undefined;
      const all = originOf(callee.object);
      return all && { ...all, picked: true };
    }
    if (node.type !== "Identifier") return { literals: [node] };
    const from = nameStandsFor(node);
    if (!from) return undefined;
    const standsFor = "entriesOf" in from ? entriesOf(from.entriesOf) : originOf(from.value);
    return from.key === undefined ? standsFor : stepInto(standsFor, from.key);
  }
  /** What a name stands for: a value, or the entry a function draws, or a property of either. */
  function nameStandsFor(
    node: NodeOf<"Identifier">,
  ): (({ value: Node } | { entriesOf: NodeOf<"CallExpression"> }) & { key?: string }) | undefined {
    const binding = bindingAt(node, node.name);
    if (!binding?.constant) return undefined;
    const from = binding.path.node;
    if (from.type === "VariableDeclarator" && from.init) {
      if (from.id.type === "Identifier") return { value: from.init };
      const key = keyIn(from.id, node.name);
      return key === undefined ? undefined : { value: from.init, key };
    }
    const fn = binding.scope.block;
    if (binding.kind !== "param" || !isFunction(fn)) return undefined;
    const param = fn.params[0];
    if (!param || !bindingNames(param).includes(node.name)) return undefined;
    const key = param.type === "Identifier" ? undefined : keyIn(param, node.name);
    if (param.type !== "Identifier" && key === undefined) return undefined;
    const drawn = drawnAt(fn);
    if (isMapCall(drawn)) return { entriesOf: drawn, ...(key === undefined ? {} : { key }) };
    const value = drawn?.type === "JSXElement" && key !== undefined ? propValue(drawn, key) : null;
    return value ? { value } : undefined;
  }
  function keyIn(pattern: Node, name: string): string | undefined {
    if (pattern.type === "ArrayPattern") {
      const at = pattern.elements.findIndex((item) => item && nameIn(item) === name);
      return at < 0 ? undefined : String(at);
    }
    if (pattern.type !== "ObjectPattern") return undefined;
    const item = pattern.properties.find(
      (each) => each.type === "ObjectProperty" && nameIn(each.value) === name,
    );
    return item && propertyKey(item);
  }
  /** `props.people` in a component used once. */
  function propOf(node: Node): Origin | undefined {
    const value = propRead(node);
    return value && originOf(value);
  }
  function propRead(node: Node): Node | undefined {
    if (!isMember(node) || node.object.type !== "Identifier") return undefined;
    const binding = bindingAt(node.object, node.object.name);
    const fn = binding?.scope.block;
    if (!fn || !isFunction(fn) || nameIn(fn.params[0] ?? fn) !== node.object.name) return undefined;
    const drawn = binding.constant ? drawnAt(fn) : undefined;
    const key = keyOf(node.property, node.computed);
    return drawn?.type === "JSXElement" && key !== undefined ? propValue(drawn, key) : undefined;
  }
  function propValue({ openingElement }: NodeOf<"JSXElement">, key: string): Node | undefined {
    const { attributes } = openingElement;
    if (attributes.some((item) => item.type !== "JSXAttribute")) return undefined;
    const given = attributes.filter(
      (item) => item.type === "JSXAttribute" && item.name.name === key,
    );
    const [only] = given;
    if (given.length !== 1 || only?.type !== "JSXAttribute") return undefined;
    return only.value?.type === "JSXExpressionContainer" ? only.value.expression : undefined;
  }
  function entriesOf(call: NodeOf<"CallExpression">): Origin | undefined {
    const lists = listsOf(call);
    return lists && { literals: lists.flatMap((list) => list.elements as Node[]), entry: true };
  }
  /** The literal lists a `map` goes through, when their entries are all written out. */
  function listsOf(call: NodeOf<"CallExpression">): NodeOf<"ArrayExpression">[] | undefined {
    const origin = isMember(call.callee) ? originOf(call.callee.object) : undefined;
    return origin?.literals.every(
      (list): list is NodeOf<"ArrayExpression"> =>
        list.type === "ArrayExpression" &&
        list.elements.every((item) => item && item.type !== "SpreadElement"),
    )
      ? (origin.literals as NodeOf<"ArrayExpression">[])
      : undefined;
  }

  function entryField(node: Node): { entries: Node[]; key: string } | undefined {
    const field = (value: Node, key: string) => {
      const origin = originOf(value);
      return origin?.entry ? { entries: origin.literals, key } : undefined;
    };
    const prop = propRead(node);
    if (prop) return entryField(prop);
    if (isMember(node)) {
      const key = keyOf(node.property, node.computed);
      return key === undefined ? undefined : field(node.object, key);
    }
    const from = node.type === "Identifier" ? nameStandsFor(node) : undefined;
    if (!from) return undefined;
    if ("entriesOf" in from) {
      const entries = entriesOf(from.entriesOf)?.literals;
      return entries && from.key !== undefined ? { entries, key: from.key } : undefined;
    }
    return from.key === undefined ? entryField(from.value) : field(from.value, from.key);
  }

  /** Whether what a function returns is on the page exactly once. */
  function drawnOnce(node: Node, hops = 0): boolean {
    let at = parents.get(node);
    while (at && !isFunction(at)) {
      if (isLoop(at)) return false;
      at = parents.get(at);
    }
    if (!at) return true;
    if (hops > MAX_HOPS) return false;
    const call = memoCall(at);
    if (call) return drawnOnce(call, hops + 1);
    const holder = parents.get(at);
    if (holder?.type === "ExportDefaultDeclaration") return true;
    const binding = nameOfHeld(at);
    const reads = binding ? readsOf(binding).map((read) => read.node) : [];
    if (
      reads.length === 1 &&
      (reads[0]!.type === "ExportDefaultDeclaration" ||
        parents.get(reads[0]!)?.type === "ExportDefaultDeclaration")
    )
      return true;
    const drawn = drawnAt(at);
    return drawn?.type === "JSXElement" && drawnOnce(drawn, hops + 1);
  }

  function copiesOf(element: Node): Copies | undefined {
    let fn = parents.get(element);
    while (fn && !isFunction(fn)) {
      if (isLoop(fn)) return undefined;
      fn = parents.get(fn);
    }
    const call = fn && drawnAt(fn);
    if (!isMapCall(call) || !drawnOnce(call)) return undefined;
    const lists = listsOf(call);
    if (!lists) return undefined;
    const entries = lists.flatMap((list) => list.elements as Node[]);
    const others = lists
      .flatMap((list) => usesAt(list) ?? [])
      .filter((use) => use.node !== call.callee);
    return { lists, entries, ...entrySays(element, fn as FunctionNode, entries), others };
  }

  /**
   * What every entry says in plain values under the names its copy can read, as code for the page
   * and as a fingerprint of each entry.
   */
  function entrySays(element: Node, fn: FunctionNode, entries: readonly Node[]) {
    const [param] = fn.params;
    const isParam = (name: string) => {
      const binding = bindingAt(element, name);
      return binding?.constant === true && binding.scope.block === fn;
    };
    let reads: [code: string, key: string | undefined][] = [];
    if (param?.type === "Identifier") {
      const keys = new Set(
        entries.flatMap((entry) =>
          entry.type === "ObjectExpression"
            ? entry.properties.flatMap((item) => propertyKey(item) ?? [])
            : entry.type === "ArrayExpression"
              ? entry.elements.map((_, index) => String(index))
              : [],
        ),
      );
      reads = keys.size
        ? [...keys].map((key) => [`${param.name}[${JSON.stringify(key)}]`, key])
        : [[param.name, undefined]];
      if (!isParam(param.name)) reads = [];
    } else if (param)
      reads = bindingNames(param).flatMap((name): typeof reads => {
        const key = isParam(name) ? keyIn(param, name) : undefined;
        return key === undefined ? [] : [[name, key]];
      });
    const says = reads.flatMap(([code, key]) => {
      const values = entries.map((entry) => plainAt(entry, key));
      return values.includes(undefined) ? [] : [{ code, values: values as { value: unknown }[] }];
    });
    return {
      says: `[${says.map(({ code }) => code).join(",")}]`,
      fingerprints: entries.map((_, index) =>
        fingerprint(JSON.stringify(says.map(({ values }) => values[index]!.value))),
      ),
    };
  }

  function nameOf(node: Node): string {
    if (node.type === "VariableDeclarator" && node.id.type !== "Identifier")
      return bindingNames(node.id).join(", ");
    const place = placeOf(node);
    if (!place) return "";
    const { root, path } = place;
    const firstIndex = path.findIndex((key) => /^\d+$/.test(key));
    const keys = path
      .slice(0, firstIndex < 0 ? undefined : firstIndex)
      .filter((key, index) => root !== "data" || index !== 1 || !/^(?:snapshot|value)$/.test(key));
    return [...(root === "data" ? [] : [root.identifier.name]), ...keys].slice(0, 3).join(".");
  }

  return { tree, usesOf, copiesOf, entryField, drawnAt, nameOf };
}

type FunctionNode = NodeOf<
  "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration"
>;
const isInlineFunction = (node: Node) =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";
const isLoop = ({ type }: Node) => type.startsWith("For") || type.endsWith("WhileStatement");

/** Everything a function may return. */
export function returned(fn: Node): Node[] {
  if (!isFunction(fn)) return [];
  if (fn.body.type !== "BlockStatement") return [fn.body];
  const found: Node[] = [];
  const pending: Node[] = [fn.body];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "ReturnStatement" && node.argument) found.push(node.argument);
    else if (!isFunction(node)) pending.push(...childNodes(node));
  }
  return found;
}

/** Whether an object may have a property that its source does not name. */
export const hidesProperties = (object: NodeOf<"ObjectExpression">) =>
  object.properties.some((item) => propertyKey(item) === undefined);

/** A value the source writes out in full; undefined when it is worked out as the page runs. */
function plain(node: Node): { value: unknown } | undefined {
  switch (node.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
      return { value: node.value };
    case "NullLiteral":
      return { value: null };
    case "TemplateLiteral":
      return node.expressions.length ? undefined : { value: node.quasis[0]!.value.cooked };
    case "UnaryExpression":
      return node.operator === "-" && node.argument.type === "NumericLiteral"
        ? { value: -node.argument.value }
        : undefined;
    case "ArrayExpression": {
      const items = node.elements.map((item) => item && plain(item));
      return items.every(Boolean) ? { value: items.map((item) => item!.value) } : undefined;
    }
    case "ObjectExpression": {
      const items = node.properties.map((item) => {
        const key = item.type === "ObjectProperty" ? propertyKey(item) : undefined;
        const value = item.type === "ObjectProperty" && key !== undefined && plain(item.value);
        return value ? ([key!, value.value] as const) : undefined;
      });
      return items.every(Boolean)
        ? { value: Object.fromEntries(items as (readonly [string, unknown])[]) }
        : undefined;
    }
    default:
      return undefined;
  }
}

/** What an entry says under a key, or itself without one. */
function plainAt(entry: Node, key: string | undefined): { value: unknown } | undefined {
  if (key === undefined) return plain(entry);
  if (entry.type === "ArrayExpression") {
    const item = entry.elements[Number(key)];
    return item ? plain(item) : { value: undefined };
  }
  if (entry.type !== "ObjectExpression" || hidesProperties(entry)) return undefined;
  const own = entry.properties.findLast((item) => propertyKey(item) === key);
  if (!own) return { value: undefined };
  return own.type === "ObjectProperty" ? plain(own.value) : undefined;
}

/** The names a pattern gives values to. */
export function bindingNames(pattern: Node | null): string[] {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((item) =>
        bindingNames(item.type === "RestElement" ? item.argument : item.value),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap(bindingNames);
    case "AssignmentPattern":
      return bindingNames(pattern.left);
    case "RestElement":
      return bindingNames(pattern.argument);
    default:
      return [];
  }
}
