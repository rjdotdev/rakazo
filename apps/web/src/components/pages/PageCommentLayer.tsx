import { useLingui } from "@lingui/react/macro";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import type { PageRect, WaitingPageComment } from "@rakazo/core";
import { pagePickKey } from "@rakazo/core";
import { BotAvatar, Button } from "@rakazo/ui-web";
import { ArrowUp, Trash2 } from "lucide-react";
import type { CSSProperties } from "react";
import type { PageCommentFace } from "../../lib/pages/page-comments";
import type { PageCommentBox } from "./use-page-commenting";

/** Centred on the lower edge of its block, and always whole inside the page's view. */
function atLowerEdge(rect: PageRect, width: string, height: number): CSSProperties {
  return {
    maxWidth: width,
    left: `clamp(8px, calc(${rect.x + rect.width / 2}px - ${width} / 2), calc(100% - ${width} - 8px))`,
    top: `clamp(8px, ${rect.y + rect.height - height / 2}px, calc(100% - ${height + 8}px))`,
  };
}

const BOX_WIDTH = "min(340px, 100cqw - 16px)";
const BUBBLE_WIDTH = "min(280px, 100cqw - 16px)";

/** What the owner writes on parts of the page, drawn over it: the page itself never sees it. */
export function PageCommentLayer({
  comments,
  places,
  box,
  face,
  problem,
  onEdit,
  onNote,
  onSave,
  onRemove,
  onCancel,
}: {
  comments: readonly WaitingPageComment[];
  places: ReadonlyMap<string, PageRect | null>;
  box: PageCommentBox | null;
  face: PageCommentFace | undefined;
  problem: string | null;
  onEdit: (comment: WaitingPageComment) => void;
  onNote: (note: string) => void;
  onSave: () => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const ready = Boolean(box?.note.trim()) && !box?.lost;
  return (
    <div className="@container pointer-events-none absolute inset-0 overflow-hidden print:hidden">
      {comments.map((comment) => {
        const key = pagePickKey(comment.pick);
        const rect = places.get(key);
        if (!rect || comment === box?.edited) return null;
        return (
          <div
            key={key}
            className="absolute flex w-full justify-center"
            style={atLowerEdge(rect, BUBBLE_WIDTH, 32)}
          >
            <button
              type="button"
              dir="auto"
              aria-label={t`Edit comment: ${comment.comment ?? ""}`}
              onClick={() => onEdit(comment)}
              className="pointer-events-auto h-8 max-w-full truncate rounded-full border-2 border-background bg-link px-3 text-body-sm text-background shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {comment.comment}
            </button>
          </div>
        );
      })}
      {box ? (
        <form
          className="absolute w-full motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
          style={atLowerEdge(places.get(pagePickKey(box.pick)) ?? box.rect, BOX_WIDTH, 44)}
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onSave();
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
              key={pagePickKey(box.pick)}
              // biome-ignore lint/a11y/noAutofocus: the box appears because its block was clicked.
              autoFocus
              dir="auto"
              aria-label={box.pick.spot.text ? t`Comment on: ${box.pick.spot.text}` : t`Comment`}
              placeholder={t`Add a comment`}
              value={box.note}
              maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
              className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
              onChange={(event) => onNote(event.target.value)}
              onKeyDown={(event) => {
                const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                if (event.key === "Enter" && composing) event.preventDefault();
                if (event.key !== "Escape") return;
                event.stopPropagation();
                if (!composing) onCancel();
              }}
            />
            {box.edited ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t`Remove comment`}
                className="rounded-full text-muted-foreground"
                onClick={onRemove}
              >
                <Trash2 className="size-4" strokeWidth={1.75} />
              </Button>
            ) : null}
            <Button
              type="submit"
              size="icon"
              className="rounded-full"
              aria-label={box.edited ? t`Save` : t`Add comment`}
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
