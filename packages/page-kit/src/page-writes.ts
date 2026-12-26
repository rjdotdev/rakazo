import type { PageNames } from "./page-names.js";
import { calleeName, isCall, isMember, memberKey, propertyKey } from "./page-names.js";
import type { Node, NodeOf } from "./page-source.js";
import { childNodes, isIn, textOf } from "./page-source.js";

export type FunctionNode = NodeOf<
  "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration"
>;
export const isFunction = (node: Node | null | undefined): node is FunctionNode =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

/** Code that changes a value where it stands, and what declares the name it does that by. */
type PageWrite = { node: Node; root?: Node };

/** What a node changes: a variable, or an object that it writes into. */
type Target = { of: Node; isObject: boolean };

export type PageWrites = {
  /** What code, with the functions it names, changes in place without having made it. */
  writesOf: (code: readonly Node[]) => PageWrite[];
  /** Whether a click or a change in code may give something to a part that is not open. */
  handsOn: (code: readonly Node[], isOpen: (declaration: Node) => boolean) => boolean;
};

/** Methods that change what they are called on: of lists, sets, maps and dates. */
const CHANGES =
  /^(?:sort|reverse|push|pop|shift|unshift|splice|fill|copyWithin|add|delete|clear|set(?:[A-Z]\w*)?)$/;
/** Those that give back what they were called on. */
const SAME = /^(?:sort|reverse|fill|copyWithin)$/;
const COPIES =
  /^(?:map|filter|slice|concat|flat|flatMap|toSorted|toReversed|toSpliced|with|split)$/;
const NEW = /^(?:useRef|structuredClone)$/;
const COPIES_OF =
  /^(?:Object\.(?:entries|keys|values|fromEntries)|Array\.(?:from|of)|JSON\.parse)$/;
const CHANGES_OF = /^(?:Object|Reflect)\.(?:assign|define|set|delete)/;
const EFFECTS = /^use(?:Layout|Insertion)?Effect$/;

export function readPageWrites({ tree, referenceOf, bindingOf }: PageNames): PageWrites {
  /** The functions a value stands for: itself, a remembered one, or those of an object of helpers. */
  function functionsIn(value: Node | null | undefined): Node[] {
    if (isFunction(value) || value?.type === "ObjectMethod") return [value];
    if (value?.type === "ObjectProperty") return functionsIn(value.value);
    if (value?.type === "ObjectExpression") return value.properties.flatMap(functionsIn);
    const isRemembered = isCall(value) && /^(?:memo|useCallback)$/.test(calleeName(tree, value));
    return isRemembered ? functionsIn(value.arguments[0]) : [];
  }

  /** The code itself and every function of the page it names, directly or through another. */
  function reach(code: readonly Node[]) {
    const roots = new Set(code);
    const nodes: Node[] = [];
    const pending = [...code];
    for (let node = pending.pop(); node; node = pending.pop()) {
      tree.step();
      nodes.push(node);
      pending.push(...childNodes(node));
      const named = referenceOf(node)?.path.node;
      for (const fn of functionsIn(named?.type === "VariableDeclarator" ? named.init : named)) {
        if (isIn(tree, fn, roots)) continue;
        roots.add(fn);
        pending.push(fn);
      }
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
        isIn(tree, from, roots) &&
        isMade(from.init, roots)
      );
    }
    if (!isCall(node)) return false;
    const name = calleeName(tree, node);
    if (SAME.test(name) && isMember(node.callee)) return isMade(node.callee.object, roots);
    // A function of the page may have the name of a method and copy nothing.
    if (isMember(node.callee) && COPIES.test(name)) return true;
    return NEW.test(name) || COPIES_OF.test(textOf(tree, node.callee));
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
    if (isBorrowed || CHANGES_OF.test(textOf(tree, callee)))
      return node.arguments.slice(0, 1).map((of) => ({ of, isObject: true }));
    // A method picked as the page runs may be any.
    return CHANGES.test(memberKey(callee) ?? "sort") ? [targetOf(callee)] : [];
  }

  /** The functions a component was handed that an effect calls, which nobody has to click for. */
  function sentBy(node: Node): Target[] {
    if (!isCall(node) || !EFFECTS.test(calleeName(tree, node))) return [];
    const { roots, nodes } = reach([node]);
    return nodes.flatMap((call) => {
      if (!isCall(call)) return [];
      const { callee } = call;
      const name = isMember(callee) ? callee.object : callee;
      const binding = name.type === "Identifier" ? referenceOf(name) : undefined;
      if (binding?.kind !== "param" || isIn(tree, binding.identifier, roots)) return [];
      // A method of one value it was handed is not a function it was handed.
      const isProps = isFunction(tree.parents.get(binding.identifier));
      return isMember(callee) === isProps ? [{ of: name, isObject: true }] : [];
    });
  }

  function writesOf(code: readonly Node[]): PageWrite[] {
    const { roots, nodes } = reach(code);
    return nodes.flatMap((node) =>
      [...changedBy(node), ...sentBy(node)].flatMap((target): PageWrite[] => {
        const { of, isObject } = target;
        let name = of;
        while (isMember(name)) name = name.object;
        const binding = name.type === "Identifier" ? bindingOf(name) : undefined;
        const isFree = isObject
          ? isMade(of, roots)
          : binding !== undefined && isIn(tree, binding.identifier, roots);
        if (isFree) return [];
        return [{ node, root: binding?.path.node }];
      }),
    );
  }

  /**
   * Whether something that open code does on a click or a change may reach the component around it,
   * by a name of that component which is not open.
   */
  function handsOn(code: readonly Node[], isOpen: (declaration: Node) => boolean) {
    const { roots, nodes } = reach(code);
    return nodes.some((node) => {
      const key = node.type === "JSXAttribute" ? node.name.name : propertyKey(node);
      if (typeof key !== "string" || !/^on[A-Z]/.test(key)) return false;
      return reach([node]).nodes.some((inner) => {
        const binding = referenceOf(inner);
        // Names of the file, not of a component, hold no state.
        if (!binding?.scope.parent || isIn(tree, binding.identifier, roots)) return false;
        return !isOpen(binding.path.node);
      });
    });
  }

  return { writesOf, handsOn };
}
