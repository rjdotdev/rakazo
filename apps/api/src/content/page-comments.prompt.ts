import type { PageEditScope } from "@rakazo/contracts";

/**
 * The owner's queued comments as one request in the page's chat: their words and the kind of block
 * each is about. The blocks' source is not here: the bot reads it from the page, where each
 * commented block is listed under the same number, so what the page says never reads as the
 * owner's own words.
 */
export function pageCommentsRequest(spots: PageEditScope["spots"]) {
  return [
    `I commented on ${spots.length === 1 ? "this spot" : `these ${spots.length} spots`} of the page. Read the page with save_page first: its result lists the source of each commented spot under the same number. Change only what each comment asks, in one save_page call that uses edits, so they become one new version. A save that changes anything outside the commented spots is refused. If a comment names another spot, pass alsoChange with the words it uses for that spot. If a comment is a question, or you think the page should stay as it is, answer it instead of changing it. If a change fails to compile, fix it and save again.`,
    ...spots.map((spot) => `${spot.n}. <${spot.component}>: ${spot.note}`),
  ].join("\n\n");
}
