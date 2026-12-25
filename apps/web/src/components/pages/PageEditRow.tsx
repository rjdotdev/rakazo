import { useLingui } from "@lingui/react/macro";
import { pageEditProgress } from "@rakazo/core";
import { BotAvatar } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useRef, useSyncExternalStore } from "react";
import type { PageSession } from "../../lib/pages/pages";
import { FALLBACK_BOT_COLOR, previewMessageText } from "../../pages/shell/chat/chat-shared";
import { Shimmer } from "../ai/primitives";

/** The open page's message box, under what became of the comments sent from it. */
export function PageEditRow({
  pageId,
  session,
  children,
}: {
  pageId: string | null;
  session: PageSession;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { activity, subscribe, get } = session.comments;
  const { messages, runs } = useSyncExternalStore(activity.subscribe, activity.get);
  const queue = useSyncExternalStore(subscribe, get);
  const progress = pageId === null ? null : pageEditProgress(messages, runs, pageId);
  // An older reply is not news to someone who opens the page later.
  const worked = useRef(false);
  if (progress?.run) worked.current = true;
  const shown = progress?.run || (progress?.reply && worked.current) ? progress : null;
  const botId = shown?.run?.botId ?? shown?.reply?.botId;
  const face = queue?.chat.faces.find(({ id }) => id === botId) ?? queue?.chat.faces[0];
  return (
    <div className={shown ? "rounded-[30px] bg-muted p-1 ring-1 ring-foreground/5" : undefined}>
      <div role="status">
        {shown ? (
          <div className="flex items-center gap-2 px-2 pb-1.5 pt-1 text-body-sm text-muted-foreground">
            <BotAvatar
              avatarSet={face?.avatarSet}
              color={face?.color ?? FALLBACK_BOT_COLOR}
              identity={botId}
              size={20}
            />
            {shown.reply ? (
              <span className="line-clamp-2 min-w-0" dir="auto">
                {previewMessageText(shown.reply)}
              </span>
            ) : shown.run?.status.startsWith("waiting") ? (
              t`Waiting for your answer in the chat`
            ) : (
              <Shimmer>{t`Editing the page...`}</Shimmer>
            )}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
