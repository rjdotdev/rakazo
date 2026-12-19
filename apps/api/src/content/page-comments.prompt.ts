export type PageCommentNote = { n: number; note: string; quote?: string; label?: string };

export function pageCommentsRequest(notes: PageCommentNote[]) {
  return [
    "Read save_page for the numbered spots. Answer questions in chat; make requested changes in one edits save. Fix compile errors and save again.",
    ...notes.map((note) => JSON.stringify(note)),
  ].join("\n\n");
}
