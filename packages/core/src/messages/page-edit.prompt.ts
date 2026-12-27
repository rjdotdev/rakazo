import type { PageEditBlock } from "@rakazo/contracts";

/** How a turn that answers comments asks for more. The answer to a question card stays in that turn. */
export const PAGE_EDIT_ASK =
  "say in your final reply what else may change and ask there for a yes. Never ask with ask_user: its answer stays in this turn, which cannot change more";

/** What a turn started by comments on a page is told; the comments are in the message's text. */
export function pageEditNote({ pageId, spots }: PageEditBlock): string {
  return `[The user picked ${spots.length === 1 ? "a part" : `${spots.length} parts`} of the page ${pageId} and commented on ${spots.length === 1 ? "it" : "each"}. Read the page with save_page first: commentedSpots has the code of each, numbered in the order of the comments, and commentedValues names what only they use. The turn that answers this message can change only those; the rest of the page, its title, icon and pin, and lists it also shows elsewhere stay as they are. Keep ids, headings, refs, saved keys and control values that other parts use. If a comment needs more than that, ${PAGE_EDIT_ASK}. Once the user says yes, change only what was asked and add nothing.]`;
}
