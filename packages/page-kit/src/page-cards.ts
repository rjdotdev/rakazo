import type { Binding } from "@babel/traverse";
import { fingerprint } from "./fingerprint.js";
import type { PageNames } from "./page-names.js";
import {
  boundNames,
  calleeName,
  isCall,
  isMember,
  memberKey,
  orNothing,
  propertyKey,
  propertyValue,
} from "./page-names.js";
import type { Node, NodeOf } from "./page-source.js";
import { textOf } from "./page-source.js";
import type { FunctionNode, PageWrites } from "./page-writes.js";
import { isFunction } from "./page-writes.js";

type CallNode = NodeOf<"CallExpression">;

/** The cards a block draws from a list that is written out and used nowhere else. */
export type Cards = {
  entries: Node[];
  /** Code that gives what an entry says while the page runs, and the fingerprints of all that. */
  says: string;
  fingerprints: string[];
};

/** Where a page draws its elements, and which list entries it draws them from. */
export type PageCards = {
  /** Whether a block is on the page once at most, whichever tab or filter is on. */
  isDrawnOnce: (element: Node) => boolean;
  /** Whether a block has no place of its own, so a comment on it goes to what uses it. */
  isShared: (element: Node) => boolean;
  cardsOf: (element: Node) => Cards | undefined;
};

/** Where the result of a function is drawn; `each` when a list draws it once per entry. */
type Site = { at: Node; each: boolean };

export function readPageCards({
  tree,
  usesOf,
  readsOf,
  referenceOf,
  bindingOf,
  sourceOf,
  writesOf,
  handsOn,
}: PageNames & PageWrites): PageCards {
  const { parents } = tree;
  const page = tree.file.program;
  function isDefault(node: Node): boolean {
    const parent = parents.get(node);
    if (parent?.type !== "ExportSpecifier") return parent?.type === "ExportDefaultDeclaration";
    return textOf(tree, parent.exported).replace(/['"]/g, "") === "default";
  }
  const isMap = (call: Node | undefined, fn: Node) =>
    isCall(call) &&
    call.arguments[0] === fn &&
    isMember(call.callee) &&
    memberKey(call.callee) === "map";
  const isCallOf = (call: Node | undefined, name: string): call is CallNode =>
    calleeName(tree, call) === name;

  /** Whether the page itself declares a component, so it may draw what it is given twice. */
  function isOfPage({ openingElement }: NodeOf<"JSXElement">): boolean {
    let { name } = openingElement;
    while (name.type === "JSXMemberExpression") name = name.object;
    const from = referenceOf(name)?.path.parent;
    return from !== undefined && from.type !== "ImportDeclaration";
  }

  /**
   * The function that draws a node, or the page itself, by way of the constants that hold it.
   * Undefined when it may be drawn several times: in a loop, through a name used twice, or by a
   * call or a component of the page that it is given to.
   */
  function drawnIn(node: Node): FunctionNode | typeof page | undefined {
    const seen = new Set<Node>();
    for (let at = parents.get(node); at; at = parents.get(at)) {
      if (isFunction(at)) return at;
      if (seen.has(at) || /^For|(?:WhileStatement|Method|(?:Call|New)Expression)$/.test(at.type))
        return undefined;
      if (at.type === "JSXElement" && isOfPage(at)) return undefined;
      seen.add(at);
      const uses = usesOf(at);
      if (!uses?.length) continue;
      if (uses.length > 1) return undefined;
      at = uses[0]!;
    }
    return page;
  }
  /** What a function is declared with: itself, or the constant that holds it. */
  function declarationOf(fn: Node): Node | undefined {
    const parent = parents.get(fn);
    if (fn.type === "FunctionDeclaration") return fn;
    return parent?.type === "VariableDeclarator" ? parent : undefined;
  }
  /** A component, or what `React.memo` makes of it, under the name that is used. */
  function remembered(fn: Node): Node {
    const holder = declarationOf(fn);
    const [use, second] = holder ? readsOf(holder) : [fn];
    const call = use && parents.get(use);
    return !second && isCallOf(call, "memo") && call.arguments[0] === use ? call : fn;
  }
  /** The one place where a function is used to draw something. */
  function siteOf(inner: FunctionNode): Site | undefined {
    const fn = remembered(inner);
    if (isDefault(fn)) return { at: page, each: false };
    const holder = declarationOf(fn);
    const [use, second] = holder ? readsOf(holder) : [fn];
    if (!use || second) return undefined;
    if (isDefault(use)) return { at: page, each: false };
    const outer = parents.get(use)!;
    if (outer.type === "JSXOpeningElement") return { at: parents.get(outer)!, each: false };
    if (isMap(outer, use)) return { at: outer, each: true };
    const isCalled =
      isCall(outer) && (outer.callee === use || (use === fn && isCallOf(outer, "useMemo")));
    return isCalled ? { at: outer, each: false } : undefined;
  }

  function isDrawnOnce(node: Node, seen: readonly Node[] = []): boolean {
    const fn = drawnIn(node);
    if (!fn || fn === page) return fn === page;
    const site = seen.includes(fn) ? undefined : siteOf(fn as FunctionNode);
    if (!site || site.each) return false;
    return site.at === page || isDrawnOnce(site.at, [...seen, fn]);
  }

  /** Whether code belongs to a component whose elements stand in several places. */
  function isShared(node: Node, seen: readonly Node[] = []): boolean {
    const fn = drawnIn(node);
    if (!fn || !isFunction(fn) || seen.includes(fn)) return false;
    const inner = [...seen, fn];
    const holder = declarationOf(remembered(fn));
    if (!holder) return isShared(fn, inner);
    const site = siteOf(fn);
    if (!site) {
      const uses = readsOf(holder);
      return uses.length > 1 && uses.every((use) => parents.get(use)?.type === "JSXOpeningElement");
    }
    if (site.at === page) return false;
    return site.at.type === "JSXElement" ? !isDrawnOnce(site.at) : isShared(site.at, inner);
  }

  const isKey = (node: Node) => {
    for (let at: Node | undefined = node; at && !isFunction(at); at = parents.get(at))
      if (at.type === "JSXAttribute") return at.name.name === "key";
    return false;
  };
  /** Whether each card is drawn from its own entry alone, and nothing else gets that entry. */
  function drawsEntryOnly(fn: FunctionNode): boolean {
    const [, number, list] = fn.params;
    if (list || fn.params.some((item) => item.type === "RestElement")) return false;
    if (fn.type !== "ArrowFunctionExpression" && /\barguments\b/.test(textOf(tree, fn)))
      return false;
    if (number) {
      const binding = number.type === "Identifier" ? bindingOf(number) : undefined;
      // As a key the number draws nothing.
      if (!binding?.constant || !binding.referencePaths.every(({ node }) => isKey(node)))
        return false;
    }
    return !writesOf([fn]).length && !handsOn([fn], () => false);
  }

  /** What a component used once is handed under a name that is read once, or undefined. */
  function handed(binding: Binding, node: Node): Node | undefined {
    const fn = binding.scope.block;
    const element = isFunction(fn) ? siteOf(fn)?.at : undefined;
    if (!isFunction(fn) || element?.type !== "JSXElement") return undefined;
    if (!binding.constant || binding.referencePaths.length !== 1) return undefined;
    const [props] = fn.params;
    const key = isMember(node) ? memberKey(node) : props && keyIn(props, binding.identifier.name);
    const { attributes } = element.openingElement;
    const own = attributes.filter((item) => item.type !== "JSXAttribute" || item.name.name === key);
    const value = own.length === 1 && own[0]?.type === "JSXAttribute" ? own[0].value : undefined;
    return value?.type === "JSXExpressionContainer" ? value.expression : undefined;
  }

  /** The literal that a name or property stands for, when a list it gives is used only there. */
  function literalOf(node: Node | null | undefined, seen: readonly Node[] = []): Node | undefined {
    if (!node || seen.includes(node)) return undefined;
    const inner = (next: Node | null | undefined) => literalOf(next, [...seen, node]);
    switch (node.type) {
      case "ObjectExpression":
        return node;
      case "ArrayExpression":
        return node.elements.every((item) => item && item.type !== "SpreadElement")
          ? node
          : undefined;
      case "LogicalExpression":
        return orNothing(node, node.left) ? inner(node.left) : undefined;
      case "MemberExpression":
      case "OptionalMemberExpression":
        if (node.object.type === "Identifier") {
          const props = bindingOf(node.object);
          if (props?.kind === "param") return inner(handed(props, node));
        }
        return part(inner(node.object), memberKey(node));
      case "CallExpression":
      case "OptionalCallExpression":
        return sourceOf(node);
      case "Identifier": {
        const binding = bindingOf(node);
        const from = binding?.path.node;
        if (binding?.kind === "param") return inner(handed(binding, node));
        if (!binding?.constant || from?.type !== "VariableDeclarator") return undefined;
        const found = from.id.type === "Identifier" ? inner(from.init) : undefined;
        return found?.type === "ArrayExpression" && readsOf(from).length !== 1 ? undefined : found;
      }
      default:
        return undefined;
    }
  }
  /** A property of an object, or `value` of an entry of the page's data. */
  function part(object: Node | undefined, key: string | undefined): Node | undefined {
    if (!object || key === undefined) return undefined;
    const isEntry = parents.get(parents.get(object)!) === tree.data;
    if (isEntry && propertyValue(object, "value")) return undefined;
    const found = propertyValue(object, isEntry && key === "value" ? "snapshot" : key);
    if (found?.type !== "ArrayExpression") return found;
    return usesOf(parents.get(found)!)?.length === 1 ? found : undefined;
  }

  function cardsOf(element: Node): Cards | undefined {
    const fn = drawnIn(element);
    if (!fn || !isFunction(fn)) return undefined;
    const site = siteOf(fn);
    if (!site?.each || !isDrawnOnce(site.at) || !drawsEntryOnly(fn)) return undefined;
    const { callee } = site.at as CallNode;
    const list = isMember(callee) ? literalOf(callee.object) : undefined;
    if (list?.type !== "ArrayExpression") return undefined;
    const entries = list.elements as Node[];
    return { entries, ...entrySays(element, fn, entries) };
  }

  /**
   * What every entry says in plain values under the names its card can read, as code for the page
   * and as a fingerprint of each entry.
   */
  function entrySays(element: Node, fn: FunctionNode, entries: readonly Node[]) {
    const [param] = fn.params;
    const isParam = (name: string) => {
      const binding = bindingOf(element as NodeOf<"Identifier">, name);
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
      reads = boundNames(param).flatMap((name): typeof reads => {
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

  return {
    isDrawnOnce: (element: Node) => isDrawnOnce(element),
    isShared: (element: Node) => isShared(element),
    cardsOf,
  };
}

/** The key under which a pattern takes a name from an entry. */
function keyIn(pattern: Node, name: string): string | undefined {
  const isName = (item: Node | null) => item?.type === "Identifier" && item.name === name;
  if (pattern.type === "ArrayPattern") {
    const at = pattern.elements.findIndex(isName);
    return at < 0 ? undefined : String(at);
  }
  if (pattern.type !== "ObjectPattern") return undefined;
  const item = pattern.properties.find(
    (each) => each.type === "ObjectProperty" && isName(each.value),
  );
  return item && propertyKey(item);
}

/** Whether an object may have a property that its source does not name. */
const hidesProperties = (object: NodeOf<"ObjectExpression">) =>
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
