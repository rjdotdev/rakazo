import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import { Alert } from "react-native";
import { sendCommentsToBot } from "./page-ask";
import { pageCommentStore } from "./page-comment-queue";

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

/** The owner's comment mode for the open page on the phone: the shared queue, sent to the bot. */
export function usePageCommenting(page: CommentPage | undefined, onChanged: () => void) {
  const { t } = useLingui();
  return usePageComments({
    page,
    store: pageCommentStore,
    onChanged,
    onFailed: () => Alert.alert(t`The comments were not sent`, t`They stay queued; send again.`),
    send: (comments, expectedVersion, clientNonce, signal, emit) =>
      page
        ? sendCommentsToBot(page, comments, expectedVersion, clientNonce, signal, emit)
        : Promise.reject(new Error("No page is open.")),
  });
}
