import type { PageCommentDraft } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX, PageCommentDraftSchema } from "@rakazo/contracts";
import { readStoredString, writeStoredString } from "../preferences/stored-preference";

const key = (pageId: string) => `rakazo.pageComments.${pageId}`;

/** The comments queued on this device for a page; anything unreadable is dropped. */
export function readQueuedComments(pageId: string): PageCommentDraft[] {
  const raw = readStoredString(key(pageId));
  if (!raw) return [];
  try {
    return PageCommentDraftSchema.array().max(PAGE_COMMENTS_MAX).catch([]).parse(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeQueuedComments(pageId: string, comments: readonly PageCommentDraft[]) {
  writeStoredString(key(pageId), comments.length ? JSON.stringify(comments) : null);
}

/** The queue on the web: kept in the browser's storage, per page. */
export const pageCommentStore = { read: readQueuedComments, write: writeQueuedComments };
