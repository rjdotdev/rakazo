import { pageLink, quotePageContent } from "../messages/page-links.js";
import type { PagePick, WaitingPageComment } from "./page-comments.js";
import type { PageSelection } from "./review.js";

/** Two picks of the same place are one comment. */
export function pagePickKey({ spot, path, words }: PagePick): string {
  return JSON.stringify([
    spot.start,
    spot.end,
    spot.hash,
    spot.copy ?? spot.repeat ?? 0,
    path ?? [],
    words ? spot.text : "",
  ]);
}

export type PageCitation = PageSelection & {
  page: { id: string; title: string };
  comment?: string;
  /** Set on a comment on a part of the page, which the bot is asked to change. */
  pick?: PagePick;
  /** The commented part is no longer on the page. */
  lost?: true;
};

export const isPageComment = (citation: PageCitation): citation is WaitingPageComment =>
  citation.pick !== undefined;

export function citationKey({ page, anchor, text, pick }: PageCitation) {
  return pick
    ? JSON.stringify([page.id, pagePickKey(pick)])
    : JSON.stringify([page.id, anchor.section, anchor.sectionOccurrence, text]);
}

// A page passage isn't part of the transcript message that contains its card.
export function pageCitationText(citations: readonly PageCitation[], pageId?: string) {
  return citations
    .map(({ page, anchor, text, comment, pick }) => {
      const source = [page.id === pageId ? "" : pageLink(page), pick ? "" : anchor.section]
        .filter(Boolean)
        .join(" · ");
      return [quotePageContent([source, text].filter(Boolean).join("\n")), comment?.trim()]
        .filter(Boolean)
        .join("\n\n");
    })
    .join("\n\n");
}
