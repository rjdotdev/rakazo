import type { PageEditBlock } from "@rakazo/contracts";

/** What a turn started by comments on a page is told; the comments are in the message's text. */
export function pageEditNote({ pageId, spots }: PageEditBlock): string {
  return `[The user picked ${spots.length === 1 ? "a part" : `${spots.length} parts`} of the page ${pageId} and commented on ${spots.length === 1 ? "it" : "each, in the order below"}. Read the page with save_page first: commentedSpots has the code of each. The turn this message starts can change only those parts; the rest of the page, its title, icon and pin stay as they are. If a comment needs more than that, say so in your reply.]`;
}
