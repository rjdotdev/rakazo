import type { PageMark } from "@rakazo/contracts";
import { fingerprint } from "./fingerprint.js";
import { readPageNames } from "./page-names.js";
import type { PageRead } from "./page-open.js";
import { withCards } from "./page-open.js";
import { elementName, rangeOf, readPageTree } from "./page-source.js";

const FIELDS = new Set(["title", "summary"]);

type ElementMark = {
  mark: PageMark;
  nameEnd: number;
  says?: string;
  fields: { name: string; mark: PageMark }[];
};

/**
 * The mark of each element that has a place of its own, with those of the title and summary written
 * on a Page. What a component used as an element in several places draws has none: a comment goes to
 * its use.
 */
function elementMarks({ tree, isShared, cardsOf }: PageRead): ElementMark[] {
  const { source } = tree;
  return tree.elements.flatMap((element) => {
    const name = elementName(tree, element);
    if (!name || isShared(element)) return [];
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
    const cards = cardsOf(element);
    const mark: PageMark = { name, start, end, hash: fingerprint(source.slice(start, end)) };
    if (cards) mark.copies = cards.fingerprints;
    return [{ mark, nameEnd: tag.end!, says: cards?.says, fields }];
  });
}

const flat = (elements: readonly ElementMark[]) =>
  elements.flatMap(({ mark, fields }) => [mark, ...fields.map((field) => field.mark)]);

export const pageMarks = (read: PageRead) => flat(elementMarks(read));

/** Every place of a page a comment can point at; none when the page cannot be marked. */
export const pageSourceMarks = async (source: string): Promise<PageMark[]> =>
  (await markPageSource(source))?.marks ?? [];

/**
 * The page's marks, and its source with each element carrying its own as an attribute, which the
 * viewer reads back; one drawn from a list also carries what its entry says. Null when the page
 * has nothing to mark or cannot be read; it then opens without comments. `rest` is waited for
 * between the steps, each of which takes a while on a large page.
 */
export async function markPageSource(
  source: string,
  rest: () => Promise<void> = async () => {},
): Promise<{ source: string; marks: PageMark[] } | null> {
  let elements: ElementMark[];
  try {
    const tree = await readPageTree(source);
    await rest();
    const names = tree && (await readPageNames(tree));
    await rest();
    elements = names ? elementMarks(withCards(names)) : [];
  } catch {
    return null;
  }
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
