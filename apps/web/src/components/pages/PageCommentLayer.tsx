import { useLingui } from "@lingui/react/macro";
import type { CommentAnswer } from "@rakazo/chat-ui/page-comments";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { BotAvatar, Button, Input } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { authClient } from "../../lib/auth/auth";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";
import { useSpaceQueries } from "../../lib/query/query";

const BAR_WIDTH = { min: 300, max: 560 };
const BAR_HEIGHT = 44;
// How far the frame's outline stands off the block it marks: the bar sits on that edge.
// The bar starts just under the block's content, so it crosses the outline and covers no text.
const BELOW = 2;
const EDGE = 8;
// The docked composer covers this much of the page's bottom.
const DOCK = 96;
// A reply longer than this is clamped to three lines with "More".
const LONG_REPLY = 150;

/** The person's own avatar dot: their photo, else their first letter. */
function PersonDot() {
  const user = authClient.useSession().data?.user;
  const initial = (user?.name || user?.email || "?").trim().charAt(0).toUpperCase();
  return user?.image ? (
    <img src={user.image} alt="" className="size-7 shrink-0 rounded-full object-cover" />
  ) : (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-label font-semibold text-primary"
    >
      {initial}
    </span>
  );
}

/**
 * What the owner sees over the page in comment mode that the page's own frame does not draw: the
 * input bar pinned to the block just picked, and the bot's answers to comments it did not change
 * the page for. The frame draws the outlines, the badges and the skeletons itself, in the page's
 * accent. This takes clicks only on its own controls.
 */
export function PageCommentLayer({
  commenting,
  botId,
}: {
  commenting: PageCommenting;
  botId: string | null;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { pick, answers } = commenting;
  // Read where the bar fits when it opens, and not again while it is open.
  useLayoutEffect(() => {
    if (layer.current) {
      setSize({ width: layer.current.clientWidth, height: layer.current.clientHeight });
    }
  }, [pick]);
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 overflow-clip print:hidden">
      {pick ? <NoteBar key={pick.editing ?? "new"} commenting={commenting} size={size} /> : null}
      {answers.length ? (
        <ul
          className="absolute right-3 flex w-[min(360px,calc(100%-24px))] flex-col gap-2"
          style={{ bottom: DOCK }}
        >
          {answers.map((answer) => (
            <li key={answer.comment.id}>
              <AnswerCard answer={answer} commenting={commenting} botId={botId} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** One floating pill on the block's bottom edge: avatar, one line, and a round send button. */
function NoteBar({
  commenting,
  size,
}: {
  commenting: PageCommenting;
  size: { width: number; height: number };
}) {
  const { t } = useLingui();
  const { pick } = commenting;
  const editing = pick?.editing;
  const [note, setNote] = useState(
    () => commenting.comments.find((comment) => comment.id === editing)?.note ?? "",
  );
  if (!pick) return null;
  const { rect } = pick;
  const room = Math.max(0, size.width - EDGE * 2);
  const width = Math.min(room, Math.min(BAR_WIDTH.max, Math.max(BAR_WIDTH.min, rect.width)));
  const left = Math.min(Math.max(EDGE, rect.x), Math.max(EDGE, size.width - width - EDGE));
  const lowest = size.height - DOCK - BAR_HEIGHT;
  const top = Math.min(lowest, Math.max(EDGE, rect.y + rect.height + BELOW));
  const ready = note.trim().length > 0;
  const full = commenting.full && !editing;
  const busy = commenting.sending.length > 0;
  return (
    <form
      className="pointer-events-auto absolute flex items-center gap-2 rounded-full border bg-popover p-2 pr-2 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
      style={{ left, top, width, height: BAR_HEIGHT }}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !full) commenting.add(note);
      }}
    >
      <PersonDot />
      <Input
        autoFocus
        aria-label={t`Your comment`}
        placeholder={full ? t`This page is full. Send its comments first.` : t`Add a comment…`}
        disabled={full}
        value={note}
        maxLength={PAGE_COMMENT_NOTE_MAX_LENGTH}
        size="sm"
        className="min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            // Closes the bar only; Escape again leaves comment mode.
            event.stopPropagation();
            commenting.cancelPick();
          }
        }}
      />
      {editing ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 rounded-full text-muted-foreground"
          aria-label={t`Delete comment`}
          onClick={() => commenting.remove(editing)}
        >
          <Trash2 />
        </Button>
      ) : null}
      <Button
        type="button"
        size="icon"
        className="shrink-0 rounded-full"
        aria-label={t`Send comments`}
        disabled={!ready || full || busy}
        onClick={() => commenting.addAndSend(note)}
      >
        <ArrowUp size={16} strokeWidth={2.2} />
      </Button>
    </form>
  );
}

/** The bot's short answer to a comment, with the choice to make the change after all. */
function AnswerCard({
  answer,
  commenting,
  botId,
}: {
  answer: CommentAnswer;
  commenting: PageCommenting;
  botId: string | null;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const bots = useQuery({ ...queries.bots.list.queryOptions(), enabled: botId !== null });
  const bot = bots.data?.find((candidate) => candidate.id === botId);
  const [more, setMore] = useState(false);
  const long = answer.reply.length > LONG_REPLY;
  return (
    <div className="pointer-events-auto flex flex-col gap-2 rounded-2xl border bg-popover p-3 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in">
      <p className="truncate text-label text-muted-foreground">{answer.comment.note}</p>
      <div className="flex items-start gap-2">
        {bot ? (
          <BotAvatar identity={bot.id} color={bot.color} avatarSet={bot.avatarSet} size={22} />
        ) : (
          <span aria-hidden="true" className="size-[22px] shrink-0 rounded-full bg-primary/15" />
        )}
        <p className={`min-w-0 text-body-sm break-words ${more ? "" : "line-clamp-3"}`}>
          {answer.reply}
        </p>
      </div>
      <div className="flex items-center justify-end gap-1">
        {long && !more ? (
          <Button type="button" variant="text" size="xs" onClick={() => setMore(true)}>
            {t`More`}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="xs" onClick={() => commenting.dismiss(answer)}>
          {t`Dismiss`}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={commenting.sending.length > 0}
          onClick={() => commenting.makeChange(answer)}
        >
          {t`Make the change`}
        </Button>
      </div>
    </div>
  );
}
