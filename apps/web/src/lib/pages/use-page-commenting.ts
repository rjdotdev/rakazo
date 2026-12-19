import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import type { PageDetail } from "@rakazo/contracts";
import { toast } from "@rakazo/ui-web";
import type { RpcClient } from "../query/rpc";
import { pageCommentStore } from "./page-comments";
import { ensurePageAiConsent, pageAskChat } from "./pages";

export function usePageCommenting({
  rpc,
  page,
  onChanged,
}: {
  rpc: RpcClient;
  page: PageDetail | undefined;
  /** The page may have a new version: read it again. */
  onChanged: () => void;
}) {
  const { t } = useLingui();
  return usePageComments({
    page,
    store: pageCommentStore,
    onChanged,
    onFailed: (pending) =>
      pending
        ? toast.info(t`The bot is still working. Check the chat for its reply.`)
        : toast.error(t`The comments are still queued. Try again.`),
    async send(comments, expectedVersion, clientNonce, signal, emit) {
      const chat = page ? pageAskChat(page) : null;
      if (!page || !chat) throw new Error("This page has no chat to send comments to.");
      await ensurePageAiConsent(rpc, chat, signal);
      const events = await rpc.pages.sendComments(
        { pageId: page.id, expectedVersion, comments, clientNonce },
        { signal },
      );
      for await (const event of events) emit(event);
    },
  });
}
