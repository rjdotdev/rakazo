import { Plural, useLingui } from "@lingui/react/macro";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { citationKey, isPageComment } from "@rakazo/core";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@rakazo/ui-web";
import { Input } from "@rakazo/ui-web/components/ui/input";
import { MessageCircle, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useOpenPage, usePageSession } from "../../../lib/pages/pages";
import { useDraftPageComments } from "./use-page-citations";

/** The comments on a page that go with the next message, each to edit or take back. */
export function PageCommentPill({ draftKey, disabled }: { draftKey: string; disabled: boolean }) {
  const { t } = useLingui();
  const session = usePageSession();
  const openPage = useOpenPage();
  const [open, setOpen] = useState(false);
  const waiting = useDraftPageComments(draftKey)!;
  const items = useSyncExternalStore(waiting.subscribe, waiting.get).citations.filter(
    isPageComment,
  );
  if (!items.length) return null;
  const lost = items.some((comment) => comment.lost);
  return (
    <div className="flex basis-full flex-wrap items-center gap-2 pb-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) waiting.dropEmpty();
          setOpen(next);
        }}
      >
        <PopoverTrigger render={<Button size="sm" className="rounded-full" disabled={disabled} />}>
          <MessageCircle className="size-3.5" strokeWidth={1.75} />
          <Plural value={items.length} one="# comment" other="# comments" />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          aria-label={t`Comments`}
          className="max-h-[50dvh] w-80 max-w-[calc(100vw-2rem)] gap-3 overflow-y-auto rounded-xl"
        >
          {items.map((comment) => {
            const excerpt = comment.text.replace(/\s+/gu, " ").slice(0, 120);
            return (
              <div key={citationKey(comment)} className="flex flex-col gap-1">
                <span className="truncate px-1 text-label text-muted-foreground" dir="auto">
                  {excerpt}
                </span>
                <div className="flex items-center gap-1">
                  <Input
                    dir="auto"
                    aria-label={t`Comment on: ${excerpt}`}
                    value={comment.comment ?? ""}
                    maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
                    onChange={(event) => waiting.reword(comment, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      waiting.dropEmpty();
                      setOpen(false);
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t`Remove comment: ${excerpt}`}
                    className="shrink-0 text-muted-foreground"
                    onClick={() => waiting.remove(comment)}
                  >
                    <X />
                  </Button>
                </div>
                {comment.lost ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => {
                      setOpen(false);
                      waiting.pickAgain(comment);
                      if (session?.dock.get().page?.id !== comment.page.id)
                        openPage(comment.page.id);
                    }}
                  >
                    {t`Pick again`}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </PopoverContent>
      </Popover>
      {lost ? (
        <span role="alert" className="text-body-sm text-muted-foreground">
          {t`A commented part changed. Pick it again or remove it.`}
        </span>
      ) : null}
    </div>
  );
}
