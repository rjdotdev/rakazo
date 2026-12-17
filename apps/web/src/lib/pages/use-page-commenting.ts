import { useLingui } from "@lingui/react/macro";
import { usePageComments } from "@rakazo/chat-ui/page-comments";
import { newClientId } from "@rakazo/core";
import { useMemo } from "react";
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
    store: pageCommentStore,
    words,
    onChanged,
    async send(comments, expectedVersion, signal, emit) {
      const chat = page ? pageAskChat(page) : null;
      if (!page || !chat) throw new Error("This page has no chat to send comments to.");
      await ensurePageAiConsent(rpc, chat, signal);
      const events = await rpc.pages.sendComments(
        { pageId: page.id, expectedVersion, comments, clientNonce: newClientId() },
        { signal },
      );
      for await (const event of events) emit(event);
    },
  });
}

export type PageCommenting = ReturnType<typeof usePageCommenting>;
