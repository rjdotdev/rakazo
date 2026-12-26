import type { Binding, NodePath, Scope } from "@babel/traverse";
import { PAGE_KIT_MODULE } from "./components.js";
import type { Node, NodeOf, PageTree } from "./page-source.js";
import { isIn, textOf } from "./page-source.js";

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
type Read = { path: Key[]; node: Node };
type Key = string | typeof ANY | typeof EXISTS;

/** Kit names that read an entry of the page's data by the id they are given. */
const READERS = new Set(["useSource", "useCollection", "WidgetPreview"]);
/** Hooks whose second argument lists what makes them run again. */
const WATCHES = /^use(?:Memo|Callback|(?:Layout|Insertion)?Effect)$/;
const STAMPS = new Set(["SourceStamp"]);
/** Constants that only give another value a name; code that goes in circles ends there. */
const MAX_HOPS = 20;
/** A key worked out as the page runs, which may be any. */
const ANY = Symbol("any");
/** Whether something is there at all, which says nothing about its parts. */
const EXISTS = Symbol("exists");

/** Every name of a page and what reads it. */
export type PageNames = {
  tree: PageTree;
  /**
   * What reads a named thing, apart from itself; undefined for a node that is not one. Reads of a
   * property called `except` are left out.
   */
  usesOf: (node: Node, except?: string) => Node[] | undefined;
  /** What reads the name a function or constant is declared with. */
  readsOf: (node: Node) => Node[];
  /** What a node that reads a name reads; undefined for any other node. */
  referenceOf: (node: Node) => Binding | undefined;
  /** The constant or parameter that a name stands for where it is used. */
  bindingOf: (node: NodeOf<"Identifier">, name?: string) => Binding | undefined;
  /** The entry of the page's data that a call reads. */
  sourceOf: (call: Node) => Node | undefined;
  /** What a named thing is called when the page is explained. */
  nameOf: (node: Node) => string;
};

type Member = NodeOf<"MemberExpression"> | NodeOf<"OptionalMemberExpression">;
type Call = NodeOf<"CallExpression"> | NodeOf<"OptionalCallExpression">;
export const isMember = (node: Node | null | undefined): node is Member =>
  node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
export const isCall = (node: Node | null | undefined): node is Call =>
  node?.type === "CallExpression" || node?.type === "OptionalCallExpression";

/** What a call calls: a function's name, or a method's. */
export function calleeName(tree: PageTree, call: Node | null | undefined): string {
  if (!isCall(call)) return "";
  return (isMember(call.callee) ? memberKey(call.callee) : textOf(tree, call.callee)) ?? "";
}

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

/** The empty list or object that stands in for a value that is not there. */
export const orNothing = (node: Node, value: Node) =>
  node.type === "LogicalExpression" &&
  node.operator !== "&&" &&
  node.left === value &&
  ((node.right.type === "ArrayExpression" && !node.right.elements.length) ||
    (node.right.type === "ObjectExpression" && !node.right.properties.length));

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
  const references = new Map<Node, Binding>();
  const readers: NodePath[] = [];
  const stamps = new Set<Node>();
  /** Whether a name is one of these from the kit, which a page may import or not. */
  function isKit(path: NodePath, name: string, names: ReadonlySet<string>): boolean {
    const binding = path.scope.getBinding(name);
    if (!binding) return names.has(name);
    const { node, parent } = binding.path;
    if (parent.type !== "ImportDeclaration" || parent.source.value !== PAGE_KIT_MODULE)
      return false;
    if (node.type === "ImportNamespaceSpecifier") return true;
    return node.type === "ImportSpecifier" && names.has(keyOf(node.imported, false) ?? "");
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
        if (binding) references.set(node, binding);
        if (binding && !binding.referencePaths.includes(path))
          missed.set(binding, [...(missed.get(binding) ?? []), path]);
        if (isKit(path, node.name, READERS)) readers.push(path);
        if (isKit(path, node.name, STAMPS)) stamps.add(node);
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

  /** Whether a hook only watches a value here; what it does with it is read where it does. */
  const isWatched = ({ parent, parentPath }: NodePath) => {
    const call = parentPath?.parent;
    const isList =
      isCall(call) && call.arguments[1] === parent && parent.type === "ArrayExpression";
    return isList && WATCHES.test(calleeName(tree, call));
  };

  /** Where a value is read, by property, also under the names constants give to parts of it. */
  function follow(from: NodePath, given: readonly Key[], hops = 0): Read[] {
    const path = [...given];
    let at = from;
    for (let outer = at.parentPath; outer; outer = at.parentPath) {
      if (isMember(outer.node) && outer.node.object === at.node)
        path.push(memberKey(outer.node) ?? ANY);
      else if (!orNothing(outer.node, at.node)) break;
      at = outer;
    }
    if (isWatched(at)) return [];
    if (at.parent.type === "UnaryExpression" && at.parent.operator === "!") path.push(EXISTS);
    const end = [{ path, node: at.node }];
    const holder = at.parent;
    if (hops > MAX_HOPS || holder?.type !== "VariableDeclarator" || holder.init !== at.node)
      return end;
    if (at.parentPath?.parent.type !== "VariableDeclaration") return end;
    if (at.parentPath.parent.kind !== "const") return end;
    const named = (name: string, more: readonly Key[]) => {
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
  /** Whether a source is given to a SourceStamp, which shows its date and state only. */
  function isStamped(node: Node): boolean {
    const attribute = parents.get(parents.get(node)!);
    const opening = attribute?.type === "JSXAttribute" ? parents.get(attribute) : undefined;
    return opening?.type === "JSXOpeningElement" && stamps.has(opening.name);
  }
  const dataReads: Read[] = readers.flatMap((path) => {
    const outer = path.parentPath!;
    const id = sourceId(outer.node, path.node);
    if (id === undefined) return [{ path: [], node: path.node }];
    if (!isCall(outer.node)) return [{ path: [id], node: outer.node }];
    const holdsValue = propertyValue(data ? propertyValue(data, id) : undefined, "value");
    return follow(outer, [id]).flatMap((read) => {
      if (isStamped(read.node)) return [{ ...read, path: [id, "asOf"] }];
      if (read.path[1] !== "value") return [read];
      // `value` wins over `snapshot` when an entry has both, so then all of it counts.
      return [{ ...read, path: holdsValue ? [id] : [id, "snapshot", ...read.path.slice(2)] }];
    });
  });
  for (const entry of data?.properties ?? [])
    if (entry.type === "ObjectProperty" && propertyValue(entry.value, "widget"))
      // The Home Screen widget shows its entry too, outside the page.
      dataReads.push({ path: [propertyKey(entry) ?? ""], node: tree.file.program });

  const known = new Map<Named["root"], Read[]>([["data", dataReads]]);
  function readsAt(root: Named["root"]): Read[] {
    const found =
      known.get(root) ??
      (root === "data" ? [] : readPaths(root).flatMap((read) => follow(read, [])));
    known.set(root, found);
    return found;
  }

  /** An entry the host links or shows elsewhere is read as a whole. */
  const splits = (object: Node) =>
    !whole.has(object) &&
    (parents.get(parents.get(object)!) !== data ||
      ["widget", "collection"].every((key) => !propertyValue(object, key)));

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

  function usesOf(node: Node, except?: string): Node[] | undefined {
    const things = named(node);
    if (!things.length) return undefined;
    return (
      things
        .flatMap(({ root, path }) => {
          // The tool that refreshes an entry gives all of it, its date and state too.
          const own = root === "data" && path[1] === "live" ? path.slice(0, 1) : path;
          return readsAt(root).filter(
            (read) =>
              read.path.every(
                (key, index) => index >= own.length || key === ANY || own[index] === key,
              ) &&
              (except === undefined || read.path[own.length] !== except),
          );
        })
        .map((read) => read.node)
        // A function that calls itself is not used by that.
        .filter((use) => !isIn(tree, use, new Set([node])))
    );
  }

  const bindingOf: PageNames["bindingOf"] = (node, name = node.name) =>
    scopes.get(node)?.getBinding(name);
  function sourceOf(call: Node) {
    const reader = isCall(call) ? readers.find(({ node }) => node === call.callee) : undefined;
    const id = reader && sourceId(call, reader.node);
    return data && id !== undefined ? propertyValue(data, id) : undefined;
  }
  function nameOf(node: Node): string {
    if (node.type === "VariableDeclarator" && node.id.type !== "Identifier")
      return boundNames(node.id).join(", ");
    const [thing] = named(node);
    if (!thing) return "";
    const { root, path } = thing;
    const keys = path.filter((key, index) => root !== "data" || index !== 1 || key !== "snapshot");
    return [...(root === "data" ? [] : [root.identifier.name]), ...keys].join(".");
  }
  const readsOf = (node: Node) =>
    named(node).flatMap(({ root }) =>
      root === "data" ? [] : readPaths(root).map((read) => read.node),
    );
  const referenceOf = (node: Node) => references.get(node);
  return { tree, usesOf, readsOf, referenceOf, bindingOf, sourceOf, nameOf };
}
