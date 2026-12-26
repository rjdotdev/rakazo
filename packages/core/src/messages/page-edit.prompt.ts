import type { PageEditBlock } from "@rakazo/contracts";

/** What a turn started by comments on a page is told; the comments are in the message's text. */
export function pageEditNote({ pageId, spots }: PageEditBlock): string {
  return `[The user picked ${spots.length === 1 ? "a part" : `${spots.length} parts`} of the page ${pageId} and commented on ${spots.length === 1 ? "it" : "each"}. Read the page with save_page first: commentedSpots has the code of each, numbered in the order of the comments, and commentedValues names what only they use. This turn can change only those; the rest of the page, its title, icon and pin, and lists it also shows elsewhere stay as they are. Keep ids, headings, refs, saved keys and control values that other parts use, or ask. If a comment needs more than that, say what else would change and ask for a yes; after it, change only what was asked and add nothing.]`;
}
