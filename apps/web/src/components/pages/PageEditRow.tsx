import { useLingui } from "@lingui/react/macro";
import { pageEditProgress, plainTextFromMarkdown } from "@rakazo/core";
import { BotAvatar } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useRef, useSyncExternalStore } from "react";
import type { PageSession } from "../../lib/pages/pages";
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
  const run = progress && "run" in progress ? progress.run : null;
  if (run) worked.current = true;
  // The message box itself shows why a turn ended without a reply.
  const reply = progress?.state === "replied" && worked.current ? progress.reply : null;
  const shown = run ?? reply;
  const botId = shown?.botId;
  const face = queue?.chat.faces.find(({ id }) => id === botId) ?? queue?.chat.faces[0];
  return (
    <div className={shown ? "rounded-[30px] bg-muted p-1 ring-1 ring-foreground/5" : undefined}>
      <div role="status">
        {shown ? (
          <div className="flex items-center gap-2 px-2 pb-1.5 pt-1 text-body-sm text-muted-foreground">
            {face ? (
              <BotAvatar avatarSet={face.avatarSet} color={face.color} identity={botId} size={20} />
            ) : null}
            {reply ? (
              <span className="line-clamp-2 min-w-0" dir="auto">
                {reply.blocks
                  .flatMap((block) =>
                    block.kind === "text" ? [plainTextFromMarkdown(block.text)] : [],
                  )
                  .join(" ")}
              </span>
            ) : run?.status.startsWith("waiting") ? (
              t`Waiting for your answer in the chat`
            ) : progress?.state === "queued" ? (
              t`Your comments are next, after what the bot is doing now`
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
