import type { PageEditScope } from "@rakazo/contracts";

/** The owner's notes, numbered as the spots save_page lists. */
export function pageCommentsRequest(spots: PageEditScope["spots"]) {
  return [
    "Read save_page for the numbered spots. Answer questions in chat; make requested changes in one edits save. Fix compile errors and save again.",
    ...spots.map((spot) => `${spot.n}. ${spot.note}`),
  ].join("\n\n");
}
