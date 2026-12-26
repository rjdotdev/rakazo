import type { Binding, NodePath, Scope } from "@babel/traverse";
import { PAGE_KIT_MODULE } from "./components.js";
import type { Node, NodeOf, PageTree, Range } from "./page-source.js";

/** Loads with the first page read. */
async function loadTraverse() {
  // The package is CommonJS, and what its default import holds depends on who loads it.
  type Traverse = typeof import("@babel/traverse")["default"];
  const { default: loaded }: { default: { default: Traverse } | Traverse } = await import(
    "@babel/traverse"
  );
  return typeof loaded === "function" ? loaded : loaded.default;
}

/** Something with a name: a declaration or the page's data, or a property written in one. */
type Named = { root: Binding | "data"; path: string[] };
type Read = { path: string[]; node: Node };

/** Kit names that read an entry of the page's data by the id they are given. */
const READERS = new Set(["useSource", "useCollection", "WidgetPreview"]);
/** List methods that change the list itself. */
const CHANGES = /^(?:sort|reverse|push|pop|shift|unshift|splice|fill|copyWithin)$/;
/** Constants that only give another value a name; code that goes in circles ends there. */
const MAX_HOPS = 20;

/** Every name of a page and what reads it. */
export type PageNames = {
  tree: PageTree;
  /** What reads a named thing, apart from itself; undefined for a node that is not one. */
  usesOf: (node: Node) => Node[] | undefined;
  /** What reads the name a function or constant is declared with. */
  readsOf: (node: Node) => Node[];
  /** The constant or parameter that a name stands for where it is used. */
  bindingOf: (node: NodeOf<"Identifier">, name?: string) => Binding | undefined;
  /** The entry of the page's data that a call reads. */
  sourceOf: (call: Node) => Node | undefined;
  /** Code in these ranges that changes a named thing in place, for everyone who uses it. */
  changedInPlace: (ranges: readonly Range[]) => [code: Node, thing: Node][];
  /** What a named thing is called when the page is explained. */
  nameOf: (node: Node) => string;
};

type Member = NodeOf<"MemberExpression"> | NodeOf<"OptionalMemberExpression">;
type Call = NodeOf<"CallExpression"> | NodeOf<"OptionalCallExpression">;
export const isMember = (node: Node | null | undefined): node is Member =>
  node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
export const isCall = (node: Node | null | undefined): node is Call =>
  node?.type === "CallExpression" || node?.type === "OptionalCallExpression";

/** The name a member or property is read by, when the source says it. */
export function keyOf(key: Node, computed: boolean): string | undefined {
  if (key.type === "StringLiteral" || key.type === "NumericLiteral") return String(key.value);
  return key.type === "Identifier" && !computed ? key.name : undefined;
}
export const memberKey = (node: Member) => keyOf(node.property, node.computed);

export function propertyKey(node: Node): string | undefined {
  return node.type === "ObjectProperty" || node.type === "ObjectMethod"
    ? keyOf(node.key, node.computed)
    : undefined;
}

/** What an object's own property holds, the last one when it is written twice. */
export function propertyValue(object: Node | undefined, key: string): Node | undefined {
  if (object?.type !== "ObjectExpression") return undefined;
  const found = object.properties.findLast((item) => propertyKey(item) === key);
  return found?.type === "ObjectProperty" ? found.value : undefined;
}

/** The names a pattern gives values to. */
export function boundNames(pattern: Node | null): string[] {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap(boundNames);
    case "ObjectProperty":
      return boundNames(pattern.value);
    case "ArrayPattern":
      return pattern.elements.flatMap(boundNames);
    case "AssignmentPattern":
      return boundNames(pattern.left);
    case "RestElement":
      return boundNames(pattern.argument);
    default:
      return [];
  }
}

/** Null when the names of the page do not add up, which would stop it from loading too. */
export async function readPageNames(tree: PageTree): Promise<PageNames | null> {
  const traverse = await loadTraverse();
  const { data, parents } = tree;
  /** Objects that read themselves through `this`, so no property of theirs stands alone. */
  const whole = new Set<Node>();
  const scopes = new Map<Node, Scope>();
  const missed = new Map<Binding, NodePath[]>();
  const readers: NodePath[] = [];
  function isReader(path: NodePath, name: string): boolean {
    const binding = path.scope.getBinding(name);
    if (!binding) return READERS.has(name);
    const { node, parent } = binding.path;
    if (parent.type !== "ImportDeclaration" || parent.source.value !== PAGE_KIT_MODULE)
      return false;
    if (node.type === "ImportNamespaceSpecifier") return true;
    return node.type === "ImportSpecifier" && READERS.has(keyOf(node.imported, false) ?? "");
  }
  try {
    traverse(tree.file, {
      enter(path) {
        const { node, parent } = path;
        scopes.set(node, path.scope);
        if (node.type === "ThisExpression")
          for (let at = parents.get(node); at; at = parents.get(at))
            if (at.type === "ObjectExpression") whole.add(at);
        if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
        if (parent.type === "JSXClosingElement") return;
        const member = parent.type === "JSXMemberExpression" && path.key === "object";
        if (member && path.parentPath?.parent.type === "JSXClosingElement") return;
        if (!member && !path.isReferencedIdentifier()) return;
        const binding = path.scope.getBinding(node.name);
        if (binding && !binding.referencePaths.includes(path))
          missed.set(binding, [...(missed.get(binding) ?? []), path]);
        if (isReader(path, node.name)) readers.push(path);
      },
    });
  } catch {
    return null;
  }

  const readPaths = (binding: Binding): NodePath[] => [
    ...binding.referencePaths,
    ...binding.constantViolations,
    ...(missed.get(binding) ?? []),
  ];

  /** Where a value is read, by property, also under the names constants give to parts of it. */
  function follow(from: NodePath, given: readonly string[], hops = 0): Read[] {
    const path = [...given];
    let at = from;
    for (let outer = at.parentPath; outer; outer = at.parentPath) {
      if (!isMember(outer.node) || outer.node.object !== at.node) break;
      const key = memberKey(outer.node);
      if (key === undefined) break;
      path.push(key);
      at = outer;
    }
    const end = [{ path, node: at.node }];
    const holder = at.parent;
    if (hops > MAX_HOPS || holder?.type !== "VariableDeclarator" || holder.init !== at.node)
      return end;
    if (at.parentPath?.parent.type !== "VariableDeclaration") return end;
    if (at.parentPath.parent.kind !== "const") return end;
    const named = (name: string, more: readonly string[]) => {
      const binding = at.scope.getBinding(name);
      return binding ? readPaths(binding).flatMap((read) => follow(read, more, hops + 1)) : end;
    };
    if (holder.id.type === "Identifier") return named(holder.id.name, path);
    if (holder.id.type !== "ObjectPattern") return end;
    return holder.id.properties.flatMap((item) => {
      const key = propertyKey(item);
      return item.type === "ObjectProperty" && key !== undefined && item.value.type === "Identifier"
        ? named(item.value.name, [...path, key])
        : [{ path, node: item }];
    });
  }

  /** The id of the entry that a kit name reads; undefined when it is worked out as the page runs. */
  function sourceId(call: Node | undefined, reader: Node): string | undefined {
    let id: Node | null | undefined;
    if (isCall(call) && call.callee === reader) id = call.arguments[0];
    else if (call?.type === "JSXOpeningElement") {
      const { attributes } = call;
      if (attributes.every((item) => item.type === "JSXAttribute"))
        id = attributes.find((item) => item.name.name === "source")?.value;
      if (id?.type === "JSXExpressionContainer") id = id.expression;
    }
    return id?.type === "StringLiteral" ? id.value : undefined;
  }
  const dataReads: Read[] = readers.flatMap((path) => {
    const outer = path.parentPath!;
    const id = sourceId(outer.node, path.node);
    if (id === undefined) return [{ path: [], node: path.node }];
    return isCall(outer.node) ? follow(outer, [id]) : [{ path: [id], node: outer.node }];
  });
  for (const entry of data?.properties ?? [])
    if (entry.type === "ObjectProperty" && propertyValue(entry.value, "widget"))
      // The Home Screen widget shows its entry too, outside the page.
      dataReads.push({ path: [propertyKey(entry) ?? ""], node: tree.file.program });
  // `useSource` gives what an entry holds as its snapshot under the name `value`.
  for (const { path } of dataReads) if (path[1] === "value") path[1] = "snapshot";

  const known = new Map<Named["root"], Read[]>([["data", dataReads]]);
  function readsAt(root: Named["root"]): Read[] {
    const found =
      known.get(root) ??
      (root === "data" ? [] : readPaths(root).flatMap((read) => follow(read, [])));
    known.set(root, found);
    return found;
  }

  /** An entry the host refreshes, links or shows elsewhere is read as a whole. */
  const splits = (object: Node) =>
    !whole.has(object) &&
    (parents.get(parents.get(object)!) !== data ||
      ["live", "widget", "collection"].every((key) => !propertyValue(object, key)));

  function declared(node: Node, name: string): Named[] {
    // Its own scope starts with its parameters, one of which may have the same name.
    const root = scopes.get(parents.get(node)!)?.getBinding(name);
    return root ? [{ root, path: [] }] : [];
  }
  /** What a node names: several for a pattern, none for a node that names nothing. */
  function named(node: Node): Named[] {
    const parent = parents.get(node);
    switch (node.type) {
      case "VariableDeclarator":
        return boundNames(node.id).flatMap((name) => declared(node, name));
      case "FunctionDeclaration":
      case "ClassDeclaration":
        return node.id ? declared(node, node.id.name) : [];
      case "ImportSpecifier":
      case "ImportDefaultSpecifier":
      case "ImportNamespaceSpecifier":
        return declared(node, node.local.name);
      case "RestElement":
        return parent?.type === "ObjectPattern"
          ? boundNames(node).flatMap((name) => declared(node, name))
          : [];
      case "ObjectMethod":
      case "ObjectProperty": {
        if (parent?.type === "ObjectPattern")
          return boundNames(node).flatMap((name) => declared(node, name));
        const key = propertyKey(node);
        if (key === undefined || parent?.type !== "ObjectExpression" || !splits(parent)) return [];
        if (parent === data) return [{ root: "data", path: [key] }];
        const holder = parents.get(parent)!;
        const isHeld =
          (holder.type === "VariableDeclarator" && holder.id.type === "Identifier") ||
          holder.type === "ObjectProperty";
        return isHeld
          ? named(holder).map(({ root, path }) => ({ root, path: [...path, key] }))
          : [];
      }
      default:
        return [];
    }
  }

  const isWithin = (node: Node, outer: Node) => {
    for (let at: Node | undefined = node; at; at = parents.get(at)) if (at === outer) return true;
    return false;
  };
  function usesOf(node: Node): Node[] | undefined {
    const things = named(node);
    if (!things.length) return undefined;
    return (
      things
        .flatMap(({ root, path }) =>
          readsAt(root).filter((read) =>
            read.path.every((key, index) => index >= path.length || path[index] === key),
          ),
        )
        .map((read) => read.node)
        // A function that calls itself is not used by that.
        .filter((use) => !isWithin(use, node))
    );
  }

  const bindingOf: PageNames["bindingOf"] = (node, name = node.name) =>
    scopes.get(node)?.getBinding(name);
  function sourceOf(call: Node) {
    const reader = isCall(call) ? readers.find(({ node }) => node === call.callee) : undefined;
    const id = reader && sourceId(call, reader.node);
    return data && id !== undefined ? propertyValue(data, id) : undefined;
  }
  /** The declaration, or the property in it, that a name or member stands for. */
  function thingAt(node: Node): Node | undefined {
    if (node.type === "Identifier") {
      const from = bindingOf(node)?.path.node;
      return from?.type === "VariableDeclarator" ? from : undefined;
    }
    const outer = isMember(node) ? thingAt(node.object) : undefined;
    if (!outer || !isMember(node)) return undefined;
    const given = outer.type === "VariableDeclarator" ? outer.init : outer;
    const entry = given ? sourceOf(given) : undefined;
    const key = memberKey(node) ?? "";
    return (
      propertyValue(entry ?? given ?? outer, entry && key === "value" ? "snapshot" : key) ?? outer
    );
  }
  const changedInPlace: PageNames["changedInPlace"] = (ranges) =>
    [...parents.keys()].flatMap((node): [Node, Node][] => {
      if (!ranges.some(({ start, end }) => start <= node.start! && end >= node.end!)) return [];
      let target: Node | undefined;
      if (isCall(node) && isMember(node.callee) && CHANGES.test(memberKey(node.callee) ?? ""))
        target = node.callee.object;
      else if (node.type === "AssignmentExpression" && isMember(node.left)) target = node.left;
      else if (node.type === "UpdateExpression" && isMember(node.argument)) target = node.argument;
      const thing = target && thingAt(target);
      return thing ? [[node, thing]] : [];
    });
  function nameOf(node: Node): string {
    if (node.type === "VariableDeclarator" && node.id.type !== "Identifier")
      return boundNames(node.id).join(", ");
    const [thing] = named(node);
    if (!thing) return "";
    const { root, path } = thing;
    const keys = path.filter((key, index) => root !== "data" || index !== 1 || key !== "snapshot");
    return [...(root === "data" ? [] : [root.identifier.name]), ...keys].slice(0, 3).join(".");
  }
  const readsOf = (node: Node) =>
    named(node).flatMap(({ root }) =>
      root === "data" ? [] : readPaths(root).map((read) => read.node),
    );
  return { tree, usesOf, readsOf, bindingOf, sourceOf, changedInPlace, nameOf };
}
