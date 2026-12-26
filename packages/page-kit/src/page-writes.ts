import type { Binding } from "@babel/traverse";
import type { PageNames } from "./page-names.js";
import { isCall, isMember, memberKey } from "./page-names.js";
import type { Node, NodeOf } from "./page-source.js";
import { childNodes, rangeOf } from "./page-source.js";

export type FunctionNode = NodeOf<
  "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration"
>;
export const isFunction = (node: Node | null | undefined): node is FunctionNode =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

/** Code that changes a value where it stands; `key` tells it from the same code on another value. */
export type PageWrite = { node: Node; root?: Node; key: string };

/** What a node changes: a variable, or an object that it writes into. */
type Target = { of: Node; isObject: boolean };

export type PageWrites = {
  /** What code, with the functions it names, changes in place without having made it. */
  writesOf: (code: readonly Node[]) => PageWrite[];
  /**
   * Whether a function called for each entry of a list may give the entry to state or to a function
   * of the component around it. `isOwn` tells which of those may have it.
   */
  handsOn: (fn: FunctionNode, isOwn?: (declaration: Node) => boolean) => boolean;
};

/** Methods that change what they are called on: of lists, sets, maps and dates. */
const CHANGES =
  /^(?:sort|reverse|push|pop|shift|unshift|splice|fill|copyWithin|add|delete|clear|set(?:[A-Z]\w*)?)$/;
/** Those that give back what they were called on. */
const SAME = /^(?:sort|reverse|fill|copyWithin)$/;
const COPIES =
  /^(?:map|filter|slice|concat|flat|flatMap|toSorted|toReversed|toSpliced|with|split|useRef|structuredClone)$/;
const COPIES_OF =
  /^(?:Object\.(?:entries|keys|values|fromEntries)|Array\.(?:from|of)|JSON\.parse)$/;
const CHANGES_OF = /^(?:Object|Reflect)\.(?:assign|define|set|delete)/;
/** What a part of the page shares with others without being handed anything. */
const SHARES = /^(?:usePageState|useContext)$/;

export function readPageWrites({ tree, referenceOf, bindingOf, readsOf }: PageNames): PageWrites {
  const { parents } = tree;
  const textOf = (node: Node) => tree.source.slice(rangeOf(node).start, rangeOf(node).end);
  const isIn = (node: Node, roots: ReadonlySet<Node>) => {
    for (let at: Node | undefined = node; at; at = parents.get(at)) if (roots.has(at)) return true;
    return false;
  };
  const calleeName = (call: Node | null | undefined) =>
    isCall(call) ? (isMember(call.callee) ? memberKey(call.callee) : textOf(call.callee)) : "";
  const isFunctionHolder = (node: Node) =>
    node.type === "FunctionDeclaration" ||
    (node.type === "VariableDeclarator" &&
      (isFunction(node.init) || /^(?:memo|useCallback)$/.test(calleeName(node.init) ?? "")));

  /** The code itself and every function of the page it names, directly or through another. */
  function reach(code: readonly Node[]) {
    const roots = new Set(code);
    const nodes: Node[] = [];
    const pending = [...code];
    for (let node = pending.pop(); node; node = pending.pop()) {
      nodes.push(node);
      pending.push(...childNodes(node));
      const named = referenceOf(node)?.path.node;
      if (!named || !isFunctionHolder(named) || isIn(named, roots)) continue;
      roots.add(named);
      pending.push(named);
    }
    return { roots, nodes };
  }

  /** Whether an expression gives something new that nothing outside these roots has. */
  function isMade(node: Node | null | undefined, roots: ReadonlySet<Node>): boolean {
    if (!node) return false;
    if (/^(?:Array|Object|New)Expression$/.test(node.type)) return true;
    if (node.type === "Identifier") {
      const binding = bindingOf(node);
      const from = binding?.path.node;
      return (
        from?.type === "VariableDeclarator" &&
        from.id.type === "Identifier" &&
        binding!.constant &&
        isIn(from, roots) &&
        isMade(from.init, roots)
      );
    }
    if (!isCall(node)) return false;
    const name = calleeName(node) ?? "";
    if (SAME.test(name) && isMember(node.callee)) return isMade(node.callee.object, roots);
    return COPIES.test(name) || COPIES_OF.test(textOf(node.callee));
  }

  const targetOf = (node: Node): Target =>
    isMember(node) ? { of: node.object, isObject: true } : { of: node, isObject: false };
  /** The variables and objects that an assignment gives something to. */
  function assigned(node: Node | null): Target[] {
    switch (node?.type) {
      case "ObjectPattern":
        return node.properties.flatMap(assigned);
      case "ObjectProperty":
        return assigned(node.value);
      case "ArrayPattern":
        return node.elements.flatMap(assigned);
      case "AssignmentPattern":
        return assigned(node.left);
      case "RestElement":
        return assigned(node.argument);
      default:
        return node && node.type !== "VariableDeclaration" ? [targetOf(node)] : [];
    }
  }
  function changedBy(node: Node): Target[] {
    switch (node.type) {
      case "AssignmentExpression":
      case "ForOfStatement":
      case "ForInStatement":
        return assigned(node.left);
      case "UpdateExpression":
        return [targetOf(node.argument)];
      case "UnaryExpression":
        return node.operator === "delete" ? [targetOf(node.argument)] : [];
    }
    if (!isCall(node) || !isMember(node.callee)) return [];
    const { callee } = node;
    // `Object.assign` and a method borrowed with `call` change what they are given first.
    const isBorrowed = isMember(callee.object) && CHANGES.test(memberKey(callee.object) ?? "");
    if (isBorrowed || CHANGES_OF.test(textOf(callee)))
      return node.arguments.slice(0, 1).map((of) => ({ of, isObject: true }));
    // A method picked as the page runs may be any.
    return CHANGES.test(memberKey(callee) ?? "sort") ? [targetOf(callee)] : [];
  }

  /** Where the value of a changed name comes from, by way of the names that lead to it. */
  function originOf(target: Node, roots: ReadonlySet<Node>): string {
    const seen = new Set<Binding>();
    const out: string[] = [];
    const pending = [target];
    for (let node = pending.pop(); node; node = pending.pop()) {
      pending.push(...childNodes(node));
      const binding = node.type === "Identifier" ? (referenceOf(node) ?? bindingOf(node)) : null;
      if (!binding || seen.has(binding)) continue;
      seen.add(binding);
      let from: Node[] = [binding.path.node];
      if (binding.kind === "param") {
        const fn = binding.scope.block;
        const holder = parents.get(fn);
        const uses = [fn, holder].flatMap((item) => (item ? readsOf(item) : []));
        from = uses.length ? uses.map((use) => parents.get(use)!) : holder ? [holder] : [];
      } else if (from[0]!.type !== "VariableDeclarator" || isMade(from[0]!.init, roots)) from = [];
      out.push(...from.map(textOf));
      pending.push(...from);
    }
    return out.join("\n");
  }

  function writesOf(code: readonly Node[]): PageWrite[] {
    const { roots, nodes } = reach(code);
    return nodes.flatMap((node) =>
      changedBy(node).flatMap((target): PageWrite[] => {
        const { of, isObject } = target;
        let name = of;
        while (isMember(name)) name = name.object;
        const binding = name.type === "Identifier" ? bindingOf(name) : undefined;
        const isFree = isObject
          ? isMade(of, roots)
          : binding !== undefined && isIn(binding.identifier, roots);
        if (isFree) return [];
        const key = `${textOf(node)}\n${originOf(of, roots)}`;
        return [{ node, root: binding?.path.node, key }];
      }),
    );
  }

  /** Whether a name of the component around a card can take something along when it is used. */
  function canTake(node: Node, { kind, path }: Binding): boolean {
    const parent = parents.get(node);
    const from = path.node;
    if (kind === "param" || isFunctionHolder(from) || (isCall(parent) && parent.callee === node))
      return true;
    if (from.type !== "VariableDeclarator") return false;
    // The second of the pair that a state hook gives sets it.
    const [state] = from.id.type === "ArrayPattern" ? from.id.elements : [node];
    return from.init?.type === "ObjectExpression" || !state || textOf(state) !== textOf(node);
  }

  function handsOn(fn: FunctionNode, isOwn: (declaration: Node) => boolean = () => false) {
    const { roots, nodes } = reach([fn]);
    /** Whether a function inside uses nothing of the card, so that nothing in it takes it along. */
    const isEmpty = (inner: FunctionNode) => {
      const own = new Set<Node>([inner]);
      const isNamed = roots.has(inner) || roots.has(parents.get(inner)!);
      return !reach([inner]).nodes.some((node) => {
        const binding = referenceOf(node);
        if (!binding || isFunctionHolder(binding.path.node)) return false;
        const isOwnName = isIn(binding.identifier, own) && !(isNamed && binding.kind === "param");
        return isIn(binding.identifier, roots) && !isOwnName;
      });
    };
    const isInEmpty = (node: Node) => {
      for (let at = parents.get(node); at && at !== fn && !roots.has(at); at = parents.get(at))
        if (isFunction(at) && isEmpty(at)) return true;
      return false;
    };
    return nodes.some((node) => {
      if (node.type === "Identifier" && SHARES.test(node.name)) return true;
      const binding = referenceOf(node);
      // Names of the file, not of a component, hold no state.
      if (!binding?.scope.parent || isIn(binding.identifier, roots)) return false;
      return canTake(node, binding) && !isOwn(binding.path.node) && !isInEmpty(node);
    });
  }

  return { writesOf, handsOn };
}
