import type { PageCommentDraft } from "@rakazo/contracts";
import { validPageComments } from "@rakazo/contracts";
import { Directory, File, Paths } from "expo-file-system";
import { currentApiBase } from "../api/api";

function folder() {
  return new Directory(
    Paths.document,
    "page-comment-queues-v1",
    encodeURIComponent(currentApiBase()),
  );
}
const name = (pageId: string) => `${encodeURIComponent(pageId)}.json`;

function read(pageId: string): PageCommentDraft[] {
  try {
    const file = new File(folder(), name(pageId));
    if (!file.exists) return [];
    return validPageComments(JSON.parse(file.textSync()));
  } catch {
    return [];
  }
}

function write(pageId: string, comments: readonly PageCommentDraft[]) {
  try {
    const directory = folder();
    const file = new File(directory, name(pageId));
    if (!comments.length) {
      if (file.exists) file.delete();
      return;
    }
    directory.create({ intermediates: true, idempotent: true });
    const next = new File(directory, `${name(pageId)}.tmp`);
    next.create({ overwrite: true });
    next.writeSync(JSON.stringify(comments));
    next.moveSync(file, { overwrite: true });
  } catch {
    return;
  }
}

export const pageCommentStore = { read, write };
