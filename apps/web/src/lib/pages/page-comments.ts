import type { PageCommentDraft } from "@rakazo/contracts";
import { validPageComments } from "@rakazo/contracts";
import { readStoredString, writeStoredString } from "../preferences/stored-preference";

const key = (pageId: string) => `rakazo.pageComments.${pageId}`;
const unsaved = new Map<string, PageCommentDraft[]>();

/** The comments queued on this device for a page; anything unreadable is dropped. */
export function readQueuedComments(pageId: string): PageCommentDraft[] {
  const pending = unsaved.get(pageId);
  if (pending) return pending;
  const raw = readStoredString(key(pageId));
  if (!raw) return [];
  try {
    return validPageComments(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeQueuedComments(pageId: string, comments: readonly PageCommentDraft[]) {
  const value = comments.length ? JSON.stringify(comments) : null;
  writeStoredString(key(pageId), value);
  if (readStoredString(key(pageId)) === value) unsaved.delete(pageId);
  else unsaved.set(pageId, [...comments]);
}

/** The queue on the web: kept in the browser's storage, per page. */
export const pageCommentStore = {
  read: readQueuedComments,
  write: writeQueuedComments,
  lock(pageId: string, change: () => void) {
    if (!navigator.locks) return change();
    return navigator.locks.request(key(pageId), change);
  },
  subscribe(pageId: string, refresh: () => void) {
    const update = (event: StorageEvent) => {
      if (event.key === null || event.key === key(pageId)) refresh();
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  },
};
