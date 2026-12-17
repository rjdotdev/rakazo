import { Plural, useLingui } from "@lingui/react/macro";
import type { PageCommentDraft } from "@rakazo/contracts";
import { Button, Popover, PopoverContent, PopoverTrigger, Spinner } from "@rakazo/ui-web";
import { ArrowUp, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";

const numberDot =
  "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-label font-semibold text-primary-foreground";

/**
 * The queued comments, counted on a filled pill in the docked composer, left of its send button.
 * It opens the list: a comment whose spot was removed first, each with a plain line when it needs
 * one, and all of them can go to the bot at once. While the bot works on them it says so instead.
 */
export function PageCommentPill({ commenting }: { commenting: PageCommenting }) {
  const { t } = useLingui();
  const { comments, sending } = commenting;
  const [open, setOpen] = useState(false);
  const removed = comments.filter((comment) => commenting.removed(comment));
  const needsYou = removed.length + comments.filter((c) => commenting.problemOf(c.id)).length;
  // A send that left something to decide opens the list once, so it is not missed.
  useEffect(() => {
    if (needsYou > 0 && sending.length === 0) setOpen(true);
  }, [needsYou, sending.length]);
  // An emptied queue closes the list, so the next comment's pill starts closed.
  useEffect(() => {
    if (!comments.length) setOpen(false);
  }, [comments.length]);
  if (!comments.length) return null;
  const working = sending.length > 0;
  const ordered = [...removed, ...comments.filter((comment) => !removed.includes(comment))];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            className="shrink-0 rounded-full"
            data-testid="page-comment-pill"
            aria-label={t`Comments on this page`}
          />
        }
      >
        {working ? (
          <>
            <Spinner className="size-3.5" />
            {t`Changing the page…`}
          </>
        ) : (
          <Plural value={comments.length} one="# comment" other="# comments" />
        )}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-[min(380px,calc(100vw-24px))] gap-1 p-2">
        <ol className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto">
          {ordered.map((comment) => (
            <CommentRow
              key={comment.id}
              comment={comment}
              number={comments.indexOf(comment) + 1}
              commenting={commenting}
              gone={removed.includes(comment)}
            />
          ))}
        </ol>
        <Button
          size="sm"
          disabled={working}
          onClick={() => {
            setOpen(false);
            commenting.send();
          }}
          className="self-end rounded-full"
        >
          {working ? <Spinner /> : <ArrowUp />}
          <Plural value={comments.length} one="Send # comment" other="Send # comments" />
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function CommentRow({
  comment,
  number,
  commenting,
  gone,
}: {
  comment: PageCommentDraft;
  number: number;
  commenting: PageCommenting;
  gone: boolean;
}) {
  const { t } = useLingui();
  const problem = commenting.problemOf(comment.id);
  const working = commenting.sending.length > 0;
  return (
    <li className="flex items-start gap-2 rounded-lg p-1.5">
      <span className={numberDot}>{number}</span>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm break-words">{comment.note}</p>
        {comment.label ? (
          <p className="truncate text-label text-muted-foreground">
            {comment.anchor?.quote ?? comment.label}
          </p>
        ) : null}
        {gone ? (
          <div className="mt-1 flex flex-col items-start gap-1 rounded-lg bg-primary/8 px-2 py-1.5 text-body-sm">
            <p>{t`Its spot was removed. Send it for the whole page?`}</p>
            <div className="flex gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={working}
                onClick={() => commenting.sendForPage(comment.id)}
              >
                {t`Send for page`}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => commenting.remove(comment.id)}>
                {t`Discard`}
              </Button>
            </div>
          </div>
        ) : problem ? (
          <div className="mt-1 flex items-center justify-between gap-2 rounded-lg bg-primary/8 px-2 py-1.5 text-body-sm">
            <p>{problem.reason}</p>
            <Button
              size="xs"
              variant="outline"
              disabled={working}
              onClick={() => commenting.retry(comment.id)}
            >
              {t`Try again`}
            </Button>
          </div>
        ) : null}
      </div>
      {gone ? null : (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t`Remove comment ${number}`}
          disabled={working}
          onClick={() => commenting.remove(comment.id)}
        >
          <X />
        </Button>
      )}
    </li>
  );
}
