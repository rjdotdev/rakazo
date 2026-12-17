import type { PageCommentOutcome } from "@rakazo/contracts";

/** One comment as the bot sees it, found again in the page's current source. */
export type PageCommentRequest = {
  /** Null for a note about the whole page. */
  component: string | null;
  /** What the picked block showed. */
  label: string;
  quote?: string;
  note: string;
  start: number;
  end: number;
  excerpt: string;
  /** The owner sent it before and the bot only answered: change it this time. */
  again?: boolean;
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
    const note = `${comment.again ? "(asked before; make the change this time) " : ""}${comment.note}`;
    if (!comment.component) return `${index + 1}. About the whole page: ${note}`;
    const excerpt =
      comment.excerpt.length > PAGE_COMMENT_EXCERPT_MAX
        ? `${comment.excerpt.slice(0, PAGE_COMMENT_EXCERPT_MAX)}…`
        : comment.excerpt;
    return [
      `${index + 1}. <${comment.component}>${picked ? `, ${picked}` : ""}: ${note}`,
      `   Source of version ${version}, characters ${comment.start}-${comment.end}:`,
      ...excerpt.split("\n").map((line) => `   ${line}`),
    ].join("\n");
  });
  return [
    `I commented on ${comments.length === 1 ? "this spot" : `these ${comments.length} spots`} of the page. Change only what each comment asks, and any other spot a comment asks you to change. Read the page first if you need its other parts. Make every change in one save_page call that uses edits, so they become one new version. If a comment is a question, or you think the page should stay as it is, answer it instead of changing it. If a change fails to compile, fix it and save again.`,
    ...list,
    "Finish with one line per comment, exactly `N: changed`, `N: answered - <one plain sentence>` or `N: could not`, where N is the comment's number. Nothing else after those lines.",
  ].join("\n\n");
}

const REPORT_LINE = /^\s*(\d{1,2})\s*:\s*(changed|answered|could not)\b\s*(?:[-–—:]\s*)?(.*)$/i;

/**
 * What the bot reported for each comment, by the numbers it was given, and its reply without
 * those lines. A comment the bot did not report is left out, never guessed.
 */
export function pageCommentOutcomes(
  reply: string,
  ids: readonly string[],
): { outcomes: PageCommentOutcome[]; text: string } {
  const outcomes = new Map<string, PageCommentOutcome>();
  const rest: string[] = [];
  for (const line of reply.split("\n")) {
    const report = REPORT_LINE.exec(line);
    const id = report && ids[Number(report[1]) - 1];
    if (!report || !id) {
      rest.push(line);
      continue;
    }
    const kind = report[2]!.toLowerCase();
    outcomes.set(id, {
      id,
      outcome: kind === "changed" ? "changed" : kind === "answered" ? "answered" : "could-not",
      text: kind === "answered" ? (report[3] ?? "").trim().slice(0, 1_000) : "",
    });
  }
  return { outcomes: [...outcomes.values()], text: rest.join("\n").trim() };
}
