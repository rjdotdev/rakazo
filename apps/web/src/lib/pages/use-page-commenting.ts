import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import { toast } from "@rakazo/ui-web";
import type { RpcClient } from "../query/rpc";
import { pageCommentStore } from "./page-comments";
import { ensurePageAiConsent, pageAskChat } from "./pages";

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

/** The owner's comment mode for an open page on the web: the shared queue, sent through the RPC. */
export function usePageCommenting({
  rpc,
  page,
  onChanged,
}: {
  rpc: RpcClient;
  page: CommentPage | undefined;
  /** The page may have a new version: read it again. */
  onChanged: () => void;
}) {
  const { t } = useLingui();
  return usePageComments({
    page,
    store: pageCommentStore,
    onChanged,
    onFailed: () => toast.error(t`The comments were not sent. They stay queued; send again.`),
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

export type PageCommenting = ReturnType<typeof usePageCommenting>;
