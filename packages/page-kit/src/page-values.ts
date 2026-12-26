import type { Binding, NodePath, Scope } from "@babel/traverse";
import traverseModule from "@babel/traverse";
import { PAGE_KIT_MODULE } from "./components.js";
import type { Node, NodeOf, PageTree } from "./page-source.js";

// The package is CommonJS, and what its default import holds depends on who loads it.
type Traverse = typeof traverseModule.default;
const loaded: { default: Traverse } | Traverse = traverseModule;
const traverse: Traverse = typeof loaded === "function" ? loaded : loaded.default;

/** Where a value stands: under a name of the code, or in the page's data, by property. */
type Place = { root: Binding | "data"; path: string[] };
/** One place that reads a value; `length` when it only counts a list's entries. */
type Use = { path: string[]; node: Node; length?: true };

/** Kit names that read an entry of the page's data by the id they are given. */
const READERS = new Set(["useSource", "useCollection", "WidgetPreview"]);

/** Every value of a page and what reads it, found by scope and property. */
export type PageValues = {
  tree: PageTree;
  /** What reads a value, apart from the value itself; undefined for a node that is not one. */
  usesOf: (node: Node) => Node[] | undefined;
  /** The literal list whose entries draw the copies of an element, and what else reads it. */
  copiesOf: (element: Node) => Copies | undefined;
  /** The function or file a name belongs to. */
  declaredIn: (name: NodeOf<"Identifier">) => Node | undefined;
  /** What a value is called when the page is explained. */
  nameOf: (node: Node) => string;
};
export type Copies = {
  list: NodeOf<"ArrayExpression">;
  entries: Node[];
  /** The function that draws one entry. */
  draw: Node;
  others: Use[];
};

const isMember = (
  node: Node | null | undefined,
): node is NodeOf<"MemberExpression"> | NodeOf<"OptionalMemberExpression"> =>
  node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
const isCall = (
  node: Node | null | undefined,
): node is NodeOf<"CallExpression"> | NodeOf<"OptionalCallExpression"> =>
  node?.type === "CallExpression" || node?.type === "OptionalCallExpression";
const isFunction = (node: Node) =>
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
export function readPageValues(tree: PageTree): PageValues | null {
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

  /** What in the end reads the value an expression gives, through constants that only name it. */
  function follow(from: NodePath, given: readonly string[]): { path: string[]; node: Node }[] {
    const path = [...given];
    let at = from;
    for (;;) {
      const outer = at.parentPath;
      if (!outer || !isMember(outer.node) || outer.node.object !== at.node) break;
      const key = keyOf(outer.node.property, outer.node.computed);
      if (key === undefined) break;
      path.push(key);
      at = outer;
    }
    const declarator = at.parent;
    const named =
      declarator?.type === "VariableDeclarator" &&
      declarator.init === at.node &&
      at.parentPath?.parent.type === "VariableDeclaration" &&
      at.parentPath.parent.kind === "const";
    const throughName = (name: string, more: readonly string[]) => {
      const binding = at.scope.getBinding(name);
      return binding ? readsOf(binding).flatMap((read) => follow(read, more)) : [];
    };
    if (named && declarator.id.type === "Identifier") return throughName(declarator.id.name, path);
    if (named && declarator.id.type === "ObjectPattern")
      return declarator.id.properties.flatMap((item) => {
        const key = item.type === "ObjectProperty" ? propertyKey(item) : undefined;
        if (item.type !== "ObjectProperty" || key === undefined) return [{ path, node: item }];
        return item.value.type === "Identifier"
          ? throughName(item.value.name, [...path, key])
          : [{ path: [...path, key], node: item }];
      });
    return [{ path, node: at.node }];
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
      const { path: known_, length } = known(data, [entry, ...keys]);
      if (known_.length) dataUses.push({ path: known_, node, ...(length ? { length } : {}) });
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

  /** The literal an expression stands for, when the source alone says it. */
  function literal(node: Node, scope: Scope): Node | undefined {
    if (isMember(node)) {
      const key = keyOf(node.property, node.computed);
      const object = key === undefined ? undefined : literal(node.object, scope);
      return object && step(object, key!)?.[1];
    }
    if (isCall(node)) {
      const [id] = node.arguments;
      const reads = dataReads.has(node.callee) && id?.type === "StringLiteral";
      return reads && data ? step(data, id.value)?.[1] : undefined;
    }
    if (node.type !== "Identifier") return node;
    const binding = scope.getBinding(node.name);
    const from = binding?.constant ? binding.path : undefined;
    if (from?.node.type !== "VariableDeclarator" || !from.node.init) return undefined;
    const value = literal(from.node.init, from.scope);
    if (from.node.id.type === "Identifier" || !value) return value;
    if (from.node.id.type !== "ObjectPattern") return undefined;
    const item = from.node.id.properties.find(
      (candidate) =>
        candidate.type === "ObjectProperty" &&
        candidate.value.type === "Identifier" &&
        candidate.value.name === node.name,
    );
    const key = item && propertyKey(item);
    return key === undefined ? undefined : step(value, key)?.[1];
  }
  const dataReads = new Set(readers.map((path) => path.node));

  /** Whether what a function returns is on the page exactly once. */
  function drawnOnce(node: Node): boolean {
    let at = parents.get(node);
    while (at && !isFunction(at)) {
      if (at.type.startsWith("For") || at.type.endsWith("WhileStatement")) return false;
      at = parents.get(at);
    }
    if (!at) return true;
    const holder = parents.get(at);
    const exported = holder?.type === "ExportDefaultDeclaration";
    const id =
      at.type === "FunctionDeclaration"
        ? at.id
        : holder?.type === "VariableDeclarator" && holder.id.type === "Identifier"
          ? holder.id
          : null;
    if (!id) return exported;
    const binding = scopes.get(holder ?? at)?.getBinding(id.name);
    const reads = binding ? readsOf(binding).map((read) => read.node) : [];
    const drawn = reads.filter(
      (read) =>
        read.type !== "ExportDefaultDeclaration" &&
        parents.get(read)?.type !== "ExportDefaultDeclaration",
    );
    if (drawn.length < reads.length) return drawn.length === 0;
    const [only] = drawn;
    return (
      drawn.length === 1 && parents.get(only!)?.type === "JSXOpeningElement" && drawnOnce(only!)
    );
  }

  function copiesOf(element: Node): Copies | undefined {
    let at = parents.get(element);
    // Inside a condition or another function an entry may draw none or several.
    while (
      at &&
      ["JSXElement", "JSXFragment", "ReturnStatement", "BlockStatement"].includes(at.type)
    )
      at = parents.get(at);
    if (at?.type !== "ArrowFunctionExpression" && at?.type !== "FunctionExpression")
      return undefined;
    if (at.body.type === "BlockStatement") {
      const returns = at.body.body.filter(({ type }) => type !== "VariableDeclaration");
      if (returns.length !== 1 || returns[0]!.type !== "ReturnStatement") return undefined;
    }
    const call = parents.get(at);
    if (!isCall(call) || call.arguments[0] !== at || !isMember(call.callee)) return undefined;
    if (keyOf(call.callee.property, call.callee.computed) !== "map" || !drawnOnce(call))
      return undefined;
    const list = literal(call.callee.object, scopes.get(call)!);
    if (list?.type !== "ArrayExpression") return undefined;
    const entries = list.elements.filter((entry) => entry !== null);
    if (entries.length !== list.elements.length) return undefined;
    if (entries.some((entry) => entry.type === "SpreadElement")) return undefined;
    const others = (usesAt(list) ?? []).filter((use) => use.node !== call.callee);
    return { list, entries, draw: at, others };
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

  const declaredIn = (name: NodeOf<"Identifier">) =>
    scopes.get(name)?.getBinding(name.name)?.scope.block;

  return { tree, usesOf, copiesOf, declaredIn, nameOf };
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
