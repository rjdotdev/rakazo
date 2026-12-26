import type { PageMark } from "@rakazo/contracts";
import { fingerprint } from "./fingerprint.js";
import type { PageTree } from "./page-source.js";
import { elementName, rangeOf, readPageTree } from "./page-source.js";
import type { PageValues } from "./page-values.js";
import { readPageValues } from "./page-values.js";

const FIELDS = new Set(["title", "summary"]);

type ElementMark = {
  mark: PageMark;
  nameEnd: number;
  says?: string;
  fields: { name: string; mark: PageMark }[];
};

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
      const hash = fingerprint(`${field}:${source.slice(at.start, at.end)}`);
      return [{ name: field, mark: { name: `Page.${field}`, ...at, hash } }];
    });
    const copies = values?.copiesOf(element);
    const mark: PageMark = { name, start, end, hash: fingerprint(source.slice(start, end)) };
    if (copies) mark.copies = copies.fingerprints;
    return [{ mark, nameEnd: tag.end!, says: copies?.says, fields }];
  });
}

const flat = (elements: readonly ElementMark[]) =>
  elements.flatMap(({ mark, fields }) => [mark, ...fields.map((field) => field.mark)]);

export const pageMarks = ({ tree, ...values }: PageValues) =>
  flat(elementMarks(tree, { tree, ...values }));

/** Every place of a page a comment can point at; none when the source does not parse. */
export async function pageSourceMarks(source: string): Promise<PageMark[]> {
  const tree = await readPageTree(source);
  return tree ? flat(elementMarks(tree, await readPageValues(tree))) : [];
}

/**
 * The page's marks, and its source with each element carrying its own as an attribute, which the
 * viewer reads back; one drawn from a list also carries what its entry says. Null when the page
 * has nothing to mark. `rest` is waited for between the steps, each of which takes a while on a
 * large page.
 */
export async function markPageSource(
  source: string,
  rest: () => Promise<void> = async () => {},
): Promise<{ source: string; marks: PageMark[] } | null> {
  const tree = await readPageTree(source);
  await rest();
  const values = tree && (await readPageValues(tree));
  await rest();
  const elements = tree ? elementMarks(tree, values) : [];
  if (!elements.length) return null;
  const text = (attribute: string, mark: PageMark) =>
    ` ${attribute}="${mark.start}:${mark.end}:${mark.hash}:${mark.name}"`;
  let out = "";
  let from = 0;
  for (const { mark, nameEnd, says, fields } of elements) {
    out += source.slice(from, nameEnd) + text("data-rk", mark);
    if (says) out += ` data-rk-entry={${says}}`;
    for (const field of fields) out += text(`data-rk-${field.name}`, field.mark);
    from = nameEnd;
  }
  return { source: out + source.slice(from), marks: flat(elements) };
}
