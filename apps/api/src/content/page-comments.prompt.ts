/** One comment as the bot sees it, found again in the page's current source. */
export type PageCommentRequest = {
  component: string;
  /** What the picked block showed. */
  label: string;
  quote?: string;
  note: string;
  start: number;
  end: number;
  excerpt: string;
};

/** The most of one block's source the bot is shown; it reads the page itself for more. */
const PAGE_COMMENT_EXCERPT_MAX = 1_500;

/** The owner's queued comments as one request in the page's chat. */
export function pageCommentsRequest(version: number, comments: readonly PageCommentRequest[]) {
  const list = comments.map((comment, index) => {
    const picked = comment.quote
      ? `selected words "${comment.quote}"`
      : comment.label
        ? `showing "${comment.label}"`
        : "";
    const excerpt =
      comment.excerpt.length > PAGE_COMMENT_EXCERPT_MAX
        ? `${comment.excerpt.slice(0, PAGE_COMMENT_EXCERPT_MAX)}…`
        : comment.excerpt;
    return [
      `${index + 1}. <${comment.component}>${picked ? `, ${picked}` : ""}: ${comment.note}`,
      `   Source of version ${version}, characters ${comment.start}-${comment.end}:`,
      ...excerpt.split("\n").map((line) => `   ${line}`),
    ].join("\n");
  });
  return [
    `I commented on ${comments.length === 1 ? "this spot" : `these ${comments.length} spots`} of the page. Change only what each comment asks, and any other spot a comment asks you to change. Read the page first if you need its other parts. Make every change in one save_page call that uses edits, so they become one new version, then say in a sentence what you changed or why you didn't.`,
    ...list,
  ].join("\n\n");
}
