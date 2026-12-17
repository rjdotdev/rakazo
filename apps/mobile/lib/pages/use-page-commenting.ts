import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import type { PageCommentDraft } from "@rakazo/contracts";
import { useMemo } from "react";
import { sendCommentsToBot } from "./page-ask";

const queues = new Map<string, PageCommentDraft[]>();

/** The queue on this phone: kept while the app runs, per page. */
const store = {
  read: (pageId: string) => queues.get(pageId) ?? [],
  write: (pageId: string, comments: readonly PageCommentDraft[]) => {
    if (comments.length) queues.set(pageId, [...comments]);
    else queues.delete(pageId);
  },
};

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

/** The owner's comment mode for the open page on the phone: the shared queue, sent to the bot. */
export function usePageCommenting(page: CommentPage | undefined, onChanged: () => void) {
  const { t } = useLingui();
  const words = useMemo(
    () => ({
      lost: t`This part of the page changed, so the comment can't find it.`,
      gone: t`This part of the page is gone, so the comment can't find it.`,
      stale: t`The page changed first. Check your comments, then send them again.`,
      unchanged: t`The bot answered but didn't change this spot.`,
      failed: t`The bot couldn't change this spot. Try again.`,
      noAnswer: t`The bot didn't answer. Try again.`,
      sendFailed: t`Couldn't send. Try again.`,
    }),
    [t],
  );
  return usePageComments({
    page,
    store,
    words,
    onChanged,
    send: (comments, expectedVersion, signal, emit) =>
      page
        ? sendCommentsToBot(page, comments, expectedVersion, signal, emit)
        : Promise.reject(new Error("No page is open.")),
  });
}
