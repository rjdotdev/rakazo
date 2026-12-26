import type { PageMark } from "@rakazo/contracts";
import { shippedHash } from "@rakazo/core";
import type { PageTree } from "./page-source.js";
import { elementName, rangeOf, readPageTree } from "./page-source.js";
import type { PageValues } from "./page-values.js";
import { readPageValues } from "./page-values.js";

const FIELDS = new Set(["title", "summary"]);

const sourceHash = (text: string) => shippedHash(text).toString(16).padStart(8, "0");

type ElementMark = { mark: PageMark; nameEnd: number; fields: { name: string; mark: PageMark }[] };

/** Each element's mark, with those of the title and summary written on a Page. */
function elementMarks(tree: PageTree, values: PageValues | null): ElementMark[] {
  const { source } = tree;
  return tree.elements.flatMap((element) => {
    const name = elementName(tree, element);
    if (!name) return [];
    const { start, end } = rangeOf(element);
    const { attributes, name: tag } = element.openingElement;
    const fields = (name === "Page" ? attributes : []).flatMap((attribute) => {
      if (attribute.type !== "JSXAttribute" || !attribute.value) return [];
      const field = String(attribute.name.name);
      if (!FIELDS.has(field)) return [];
      const at = rangeOf(attribute.value);
      const hash = sourceHash(`${field}:${source.slice(at.start, at.end)}`);
      return [{ name: field, mark: { name: `Page.${field}`, ...at, hash } }];
    });
    const entries = values?.copiesOf(element)?.entries.map((entry) => rangeOf(entry));
    const mark: PageMark = { name, start, end, hash: sourceHash(source.slice(start, end)) };
    if (entries) mark.copies = entries.map((at) => sourceHash(source.slice(at.start, at.end)));
    return [{ mark, nameEnd: tag.end!, fields }];
  });
}

const flat = (elements: readonly ElementMark[]) =>
  elements.flatMap(({ mark, fields }) => [mark, ...fields.map((field) => field.mark)]);

export const pageMarks = ({ tree, ...values }: PageValues) =>
  flat(elementMarks(tree, { tree, ...values }));

/** Every place of a page a comment can point at; none when the source does not parse. */
export function pageSourceMarks(source: string): PageMark[] {
  const tree = readPageTree(source);
  return tree ? flat(elementMarks(tree, readPageValues(tree))) : [];
}

/**
 * The page's marks, and its source with each element carrying its own as an attribute, which the
 * viewer reads back. Null when the page has nothing to mark.
 */
export function markPageSource(source: string): { source: string; marks: PageMark[] } | null {
  const tree = readPageTree(source);
  const elements = tree ? elementMarks(tree, readPageValues(tree)) : [];
  if (!elements.length) return null;
  const text = (attribute: string, mark: PageMark) =>
    ` ${attribute}="${mark.start}:${mark.end}:${mark.hash}:${mark.name}"`;
  let out = "";
  let from = 0;
  for (const { mark, nameEnd, fields } of elements) {
    out += source.slice(from, nameEnd) + text("data-rk", mark);
    for (const field of fields) out += text(`data-rk-${field.name}`, field.mark);
    from = nameEnd;
  }
  return { source: out + source.slice(from), marks: flat(elements) };
}
