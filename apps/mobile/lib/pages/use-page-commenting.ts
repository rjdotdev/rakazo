import { usePageComments } from "@rakazo/chat-ui/page-comments";
import { sendCommentsToBot } from "./page-ask";
import { pageCommentStore } from "./page-comment-queue";

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

export function usePageCommenting(page: CommentPage | undefined, onChanged: () => void) {
  return usePageComments({
    page,
    store: pageCommentStore,
    onChanged,
    send: (comments, expectedVersion, signal, emit) =>
      page
        ? sendCommentsToBot(page, comments, expectedVersion, signal, emit)
        : Promise.reject(new Error("No page is open.")),
  });
}
