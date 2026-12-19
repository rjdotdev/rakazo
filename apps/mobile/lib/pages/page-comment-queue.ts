import type { PageCommentDraft } from "@rakazo/contracts";
import { validPageComments } from "@rakazo/contracts";
import { Directory, File, Paths } from "expo-file-system";
import { currentApiBase } from "../api/api";

// Like an unsent composer draft, a queued comment lives in documents, not the cache the OS may clear.
function folder() {
  return new Directory(
    Paths.document,
    "page-comment-queues-v1",
    encodeURIComponent(currentApiBase()),
  );
}
const name = (pageId: string) => `${encodeURIComponent(pageId)}.json`;
const unsaved = new Map<string, PageCommentDraft[]>();

/** The comments queued on this phone for a page; anything unreadable is dropped. */
function read(pageId: string): PageCommentDraft[] {
  const pending = unsaved.get(`${currentApiBase()}/${pageId}`);
  if (pending) return pending;
  try {
    const file = new File(folder(), name(pageId));
    if (!file.exists) return [];
    return validPageComments(JSON.parse(file.textSync()));
  } catch {
    return [];
  }
}

function write(pageId: string, comments: readonly PageCommentDraft[]) {
  const key = `${currentApiBase()}/${pageId}`;
  unsaved.delete(key);
  try {
    const file = new File(folder(), name(pageId));
    if (!comments.length) {
      if (file.exists) file.delete();
      return;
    }
    folder().create({ intermediates: true, idempotent: true });
    // The new queue replaces the saved one only once it is fully written.
    const next = new File(folder(), `${name(pageId)}.tmp`);
    next.create({ overwrite: true });
    next.writeSync(JSON.stringify(comments));
    next.moveSync(file, { overwrite: true });
  } catch {
    unsaved.set(key, [...comments]);
  }
}

/** The queue on the phone: kept across launches, per server and page. */
export const pageCommentStore = { read, write };
