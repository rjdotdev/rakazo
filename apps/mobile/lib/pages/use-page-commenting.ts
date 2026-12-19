import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import type { PageDetail } from "@rakazo/contracts";
import { Alert } from "react-native";
import { sendPageComments } from "../api/api-live";
import { ensurePageAiConsent } from "./page-ask";
import { pageCommentStore } from "./page-comment-queue";

export function usePageCommenting(page: PageDetail | undefined, onChanged: () => void) {
  const { t } = useLingui();
  return usePageComments({
    page,
    store: pageCommentStore,
    onChanged,
    onFailed: (pending) =>
      Alert.alert(
        pending
          ? t`The bot is still working. Check the chat for its reply.`
          : t`The comments are still queued. Try again.`,
      ),
    async send(comments, expectedVersion, clientNonce, signal, emit) {
      if (!page) return;
      await ensurePageAiConsent(page, signal);
      await sendPageComments(
        { pageId: page.id, expectedVersion, comments, clientNonce },
        emit,
        signal,
      );
    },
  });
}
