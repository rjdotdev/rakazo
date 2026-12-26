import { useLingui } from "@lingui/react/macro";
import type { PageEditInput, ThreadSnapshot } from "@rakazo/contracts";
import type { ComposerMention } from "@rakazo/core";
import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useMemo, useState } from "react";
import { ensurePageChatConsent } from "../../../lib/pages/open-page";
import type { PageCommentFace } from "../../../lib/pages/page-comments";
import { usePageSession } from "../../../lib/pages/pages";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";
import { useDraftPageComments } from "./use-page-citations";

/** Connects a chat's composer with the page open over it: its waiting comments, and their send. */
export function usePageCommentSend({
  draftKey,
  chat,
  faces,
  snapshot,
  rpc,
  onError,
}: {
  draftKey: string;
  /** The chat whose pages can be commented on from here; none from a side chat. */
  chat: { botId: string } | { groupId: string } | null;
  faces: readonly PageCommentFace[];
  snapshot: ThreadSnapshot | null;
  rpc: RpcClient;
  onError: (message: string | null) => void;
}) {
  const { t } = useLingui();
  const shared = usePageSession()?.comments;
  const waiting = useDraftPageComments(draftKey);
  const [asking, setAsking] = useState(false);
  const chatKey = JSON.stringify([chat, faces]);
  useEffect(() => {
    if (!shared || !chat || !waiting) return;
    return shared.attach({ chat: { ...chat, faces }, waiting });
  }, [shared, waiting, chatKey]);
  const messages = snapshot?.messages;
  const runs = useMemo(
    () =>
      [...(snapshot?.activeRuns ?? []), ...(snapshot?.run ? [snapshot.run] : [])].filter((run) =>
        (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status),
      ),
    [snapshot?.activeRuns, snapshot?.run],
  );
  const follows = chat !== null;
  useEffect(() => {
    if (follows) shared?.activity.set({ messages: messages ?? [], runs });
  }, [shared, follows, messages, runs]);
  return {
    asking,
    /** Whether a send with comments may go out: only to the page's chat, with AI data allowed. */
    async allow(pageEdit: PageEditInput | undefined, mentions: readonly ComposerMention[]) {
      if (!pageEdit) return true;
      if (!chat || mentions.some((mention) => mention.kind === "group")) {
        onError(t`Comments on a page can only be sent in its own chat.`);
        return false;
      }
      setAsking(true);
      try {
        await ensurePageChatConsent(rpc, chat, undefined, (input) => rpc.aiConsent.decline(input));
        return true;
      } catch (error) {
        onError(errorText(error, t`Failed to send message`));
        return false;
      } finally {
        setAsking(false);
      }
    },
    failed: (nonce: string, error: unknown) => waiting?.failed(nonce, error),
    /** After a send that failed: shows which comments lost their part, also with the page closed. */
    async refollow({ pageId }: PageEditInput) {
      const page = await bestEffort("follow page comments", rpc.pages.get({ pageId, marks: true }));
      if (page?.marks) waiting?.follow({ id: pageId, marks: page.marks });
    },
  };
}
