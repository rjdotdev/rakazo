import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import { useMemo } from "react";
import { sendCommentsToBot } from "./page-ask";
import { pageCommentStore } from "./page-comment-queue";

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

/** The owner's comment mode for the open page on the phone: the shared queue, sent to the bot. */
export function usePageCommenting(page: CommentPage | undefined, onChanged: () => void) {
  const { t } = useLingui();
  const words = useMemo(
    () => ({
      stale: t`The page changed first. Check your comments, then send them again.`,
      couldNot: t`Couldn't change this.`,
      sendFailed: t`Couldn't send. Try again.`,
    }),
    [t],
  );
  return usePageComments({
    page,
    store: pageCommentStore,
    words,
    onChanged,
    send: (comments, expectedVersion, signal, emit) =>
      page
        ? sendCommentsToBot(page, comments, expectedVersion, signal, emit)
        : Promise.reject(new Error("No page is open.")),
  });
}
