import type { PageCommentDraft } from "@rakazo/contracts";
export function pageCommentsRequest(notes: PageCommentDraft[]) {
  return [
    "Read spots with save_page. Answer in chat or edit only those spots in one save. Fix errors and retry.",
    ...notes.map(({ note, label, anchor: { quote, path, occurrence } }, index) =>
      JSON.stringify({ n: index + 1, note, quote, label, path, occurrence }),
    ),
  ].join("\n\n");
}
