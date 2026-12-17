import { Plural, useLingui } from "@lingui/react/macro";
import { Button, Popover, PopoverContent, PopoverTrigger, Spinner } from "@rakazo/ui-web";
import { ArrowUp, MessageSquare, X } from "lucide-react";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";
import { Notice } from "../Notice";

/**
 * The queued comments, counted above the docked composer; opens the list, where each can be
 * removed and all go to the bot at once. While the bot works on them it says so instead.
 */
export function PageCommentPill({ commenting }: { commenting: PageCommenting }) {
  const { t } = useLingui();
  const { comments, sending } = commenting;
  if (!comments.length) return null;
  const working = sending.length > 0;
  return (
    <div className="mb-2 flex">
      <Popover>
        <PopoverTrigger
          render={<Button variant="floating" size="sm" data-testid="page-comment-pill" />}
        >
          {working ? (
            <Spinner className="size-3.5" />
          ) : (
            <MessageSquare className="size-3.5" strokeWidth={1.75} />
          )}
          {working ? (
            t`Changing the page…`
          ) : (
            <Plural value={comments.length} one="# comment" other="# comments" />
          )}
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          className="w-[min(380px,calc(100vw-24px))] gap-1 p-2"
        >
          <ol className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto">
            {comments.map((comment, index) => {
              const problem = commenting.problemOf(comment.id);
              return (
                <li key={comment.id} className="flex items-start gap-2 rounded-lg p-1.5">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-label font-semibold text-primary-foreground">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-body-sm break-words">{comment.note}</p>
                    {comment.label ? (
                      <p className="truncate text-label text-muted-foreground">
                        {comment.anchor.quote ?? comment.label}
                      </p>
                    ) : null}
                    {problem ? (
                      <Notice tone="error" className="mt-1 px-2 py-1.5">
                        {problem}
                      </Notice>
                    ) : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t`Remove comment ${index + 1}`}
                    disabled={working}
                    onClick={() => commenting.remove(comment.id)}
                  >
                    <X />
                  </Button>
                </li>
              );
            })}
          </ol>
          <Button size="sm" disabled={working} onClick={commenting.send} className="self-end">
            {working ? <Spinner /> : <ArrowUp />}
            <Plural value={comments.length} one="Send # comment" other="Send # comments" />
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
