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
 * It opens the list, where a comment can be removed, and all of them can go to the bot at once.
 * While the bot works on them it says so instead.
 */
export function PageCommentPill({ commenting }: { commenting: PageCommenting }) {
  const { t } = useLingui();
  const { comments, sending } = commenting;
  const [open, setOpen] = useState(false);
  // An emptied queue closes the list, so the next comment's pill starts closed.
  useEffect(() => {
    if (!comments.length) setOpen(false);
  }, [comments.length]);
  if (!comments.length) return null;
  const working = sending.length > 0;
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
          {comments.map((comment, index) => (
            <CommentRow
              key={comment.id}
              comment={comment}
              number={index + 1}
              commenting={commenting}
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
}: {
  comment: PageCommentDraft;
  number: number;
  commenting: PageCommenting;
}) {
  const { t } = useLingui();
  const working = commenting.sending.length > 0;
  return (
    <li className="flex items-start gap-2 rounded-lg p-1.5">
      <span className={numberDot}>{number}</span>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm break-words">{comment.note}</p>
        {comment.label ? (
          <p className="truncate text-label text-muted-foreground">
            {comment.anchor.quote ?? comment.label}
          </p>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t`Remove comment ${number}`}
        disabled={working}
        onClick={() => commenting.remove(comment.id)}
      >
        <X />
      </Button>
    </li>
  );
}
