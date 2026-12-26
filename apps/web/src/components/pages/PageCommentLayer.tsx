import { useLingui } from "@lingui/react/macro";
import { PAGE_COMMENTS_MAX, REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import type { PageNote, PageRect, WaitingPageComment, WaitingPageCommentStore } from "@rakazo/core";
import { citationKey, pagePickKey } from "@rakazo/core";
import { BotAvatar, Button } from "@rakazo/ui-web";
import { ArrowUp, Trash2 } from "lucide-react";
import type { CSSProperties } from "react";
import type { PageCommentFace } from "../../lib/pages/page-comments";

const centred = (rect: PageRect, width: string): CSSProperties => ({
  maxWidth: width,
  left: `clamp(8px, calc(${rect.x + rect.width / 2}px - ${width} / 2), calc(100% - ${width} - 8px))`,
});
const lowerEdge = (rect: PageRect, height: number) => `${rect.y + rect.height - height / 2}px`;
/** The lowest place that the message box over the page leaves free. */
const lowest = (height: number) => `calc(100% - var(--page-dock, 0px) - ${height + 8}px)`;

/** On the lower edge of its block, or as low as can be seen of a taller one; it scrolls away too. */
const bubbleAt = (rect: PageRect): CSSProperties => ({
  ...centred(rect, BUBBLE_WIDTH),
  top: `min(${lowerEdge(rect, 32)}, max(${rect.y + 8}px, ${lowest(32)}))`,
});
/** On the lower edge of its block, and always whole inside the page's view. */
const boxAt = (rect: PageRect): CSSProperties => ({
  ...centred(rect, BOX_WIDTH),
  top: `clamp(8px, ${lowerEdge(rect, 44)}, ${lowest(44)})`,
});

const BOX_WIDTH = "min(340px, 100cqw - 16px)";
const BUBBLE_WIDTH = "min(280px, 100cqw - 16px)";

/** What the owner writes on parts of the page, drawn over it: the page itself never sees it. */
export function PageCommentLayer({
  comments,
  places,
  note,
  pickedAt,
  face,
  store,
}: {
  comments: readonly WaitingPageComment[];
  places: ReadonlyMap<string, PageRect | null>;
  note: PageNote | null;
  pickedAt: PageRect;
  face: PageCommentFace | undefined;
  store: WaitingPageCommentStore;
}) {
  const { t } = useLingui();
  const ready = Boolean(note?.text.trim()) && !note?.lost;
  const edited = comments.find((comment) => citationKey(comment) === note?.edits);
  const refused = note?.refused;
  const problem = note?.lost
    ? t`This part changed. Pick it again.`
    : !refused
      ? null
      : "full" in refused
        ? t`A message can carry up to ${PAGE_COMMENTS_MAX} comments.`
        : t`Send or remove your comments on ${refused.otherPage} first.`;
  return (
    <div className="@container pointer-events-none absolute inset-0 overflow-hidden print:hidden">
      {comments.map((comment) => {
        const key = pagePickKey(comment.pick);
        const rect = places.get(key);
        if (!rect || comment.lost || citationKey(comment) === note?.edits) return null;
        return (
          <div key={key} className="absolute flex w-full justify-center" style={bubbleAt(rect)}>
            <button
              type="button"
              dir="auto"
              aria-label={t`Edit comment: ${comment.comment ?? ""}`}
              onClick={() => store.edit(comment)}
              className="pointer-events-auto h-8 max-w-full truncate rounded-full border-2 border-background bg-link px-3 text-body-sm text-background shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {comment.comment}
            </button>
          </div>
        );
      })}
      {note ? (
        <form
          className="absolute w-full motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
          style={boxAt(places.get(pagePickKey(note.pick)) ?? pickedAt)}
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) store.save();
          }}
        >
          <div className="pointer-events-auto flex h-11 items-center gap-2 rounded-full bg-popover pe-1.5 ps-2 text-popover-foreground shadow-lg ring-1 ring-foreground/10">
            {face ? (
              <BotAvatar
                avatarSet={face.avatarSet}
                color={face.color}
                identity={face.id}
                size={28}
              />
            ) : null}
            <input
              // Another block is another box, with the cursor in it.
              key={pagePickKey(note.pick)}
              // biome-ignore lint/a11y/noAutofocus: the box appears because its block was clicked.
              autoFocus
              dir="auto"
              aria-label={note.pick.spot.text ? t`Comment on: ${note.pick.spot.text}` : t`Comment`}
              placeholder={t`Add a comment`}
              value={note.text}
              maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
              className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
              onChange={(event) => store.write(event.target.value)}
              onKeyDown={(event) => {
                const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                if (event.key === "Enter" && composing) event.preventDefault();
                if (event.key !== "Escape") return;
                event.stopPropagation();
                if (!composing) store.cancel();
              }}
            />
            {edited ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t`Remove comment`}
                className="rounded-full text-muted-foreground"
                onClick={() => store.remove(edited)}
              >
                <Trash2 className="size-4" strokeWidth={1.75} />
              </Button>
            ) : null}
            <Button
              type="submit"
              size="icon"
              className="rounded-full"
              aria-label={edited ? t`Save` : t`Add comment`}
              disabled={!ready}
            >
              <ArrowUp className="size-4" strokeWidth={2.2} />
            </Button>
          </div>
          {problem ? (
            <p
              role="alert"
              className="mx-auto mt-1.5 w-fit rounded-lg bg-popover px-2.5 py-1 text-label text-popover-foreground shadow-md ring-1 ring-foreground/10"
            >
              {problem}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
