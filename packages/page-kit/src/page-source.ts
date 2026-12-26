import type { ParseResult } from "@babel/parser";
import type { Node as BabelNode } from "@babel/traverse";
import { pageDataRange } from "./compile.js";

export type Node = BabelNode;
export type NodeOf<T extends Node["type"]> = Extract<Node, { type: T }>;
export type Range = { start: number; end: number };

/** A page's source as a syntax tree. */
export type PageTree = {
  source: string;
  file: ParseResult;
  /** The entries of the page-sources comment, read as an object of the same tree. */
  data: NodeOf<"ObjectExpression"> | null;
  parents: Map<Node, Node>;
  /** Counts one step of a walk, and throws once all walks of this page took too many. */
  step: () => void;
  elements: NodeOf<"JSXElement">[];
};

/** Some 40 times what a page of ordinary parts takes at the largest size: about two seconds. */
const STEPS_MAX = 10_000_000;

const SKIPPED = new Set(["loc", "range", "extra", "errors", "comments", "tokens"]);
export const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** What a node is made of, without where it stands and how it was written. */
export function nodeFields(node: Node): [string, unknown][] {
  return Object.entries(node).filter(
    ([key]) => key !== "start" && key !== "end" && !SKIPPED.has(key) && !key.endsWith("Comments"),
  );
}

export function childNodes(node: Node): Node[] {
  return nodeFields(node).flatMap(([, value]) =>
    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],
  );
}

export const rangeOf = (node: Node): Range => ({ start: node.start!, end: node.end! });

export const textOf = ({ source }: PageTree, { start, end }: Node) => source.slice(start!, end!);

/** Whether a node is one of these or stands in one. */
export function isIn({ parents }: PageTree, node: Node, outer: ReadonlySet<Node>): boolean {
  for (let at: Node | undefined = node; at; at = parents.get(at)) if (outer.has(at)) return true;
  return false;
}

/** A page's tree, or null when it does not parse. The parser loads with the first page read. */
export async function readPageTree(source: string): Promise<PageTree | null> {
  const { parse } = await import("@babel/parser");
  let file: ParseResult;
  let data: PageTree["data"] = null;
  try {
    const json = pageDataRange(source);
    // The comment becomes an object in brackets of the same length, so every offset still holds.
    const code = json
      ? `${" ".repeat(json.start - 1)}(${source.slice(json.start, json.end)});${source.slice(json.end + 2)}`
      : source;
    file = parse(code, { sourceType: "module", plugins: ["jsx"] });
    if (json) {
      const statement = file.program.body.shift();
      if (
        statement?.type !== "ExpressionStatement" ||
        statement.expression.type !== "ObjectExpression"
      )
        return null;
      data = statement.expression;
    }
  } catch {
    return null;
  }
  let steps = 0;
  const step = () => {
    if (++steps > STEPS_MAX) throw new Error("This page takes too long to read.");
  };
  const parents = new Map<Node, Node>();
  const elements: PageTree["elements"] = [];
  const pending: Node[] = data ? [data, file.program] : [file.program];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "JSXElement") elements.push(node);
    for (const child of childNodes(node)) {
      parents.set(child, node);
      pending.push(child);
    }
  }
  elements.sort((a, b) => a.start! - b.start! || b.end! - a.end!);
  // Every walk climbs, so they are counted there.
  parents.get = (node) => {
    step();
    return Map.prototype.get.call(parents, node);
  };
  return { source, file, data, parents, step, elements };
}

const FRAGMENTS = new Set(["Fragment", "React.Fragment"]);

/** An element's tag; empty for a fragment and for a name no mark can carry. */
export function elementName(tree: PageTree, { openingElement }: NodeOf<"JSXElement">) {
  const name = textOf(tree, openingElement.name).replace(/\s/g, "");
  return FRAGMENTS.has(name) || !/^[\w.$]+$/.test(name) ? "" : name;
}
