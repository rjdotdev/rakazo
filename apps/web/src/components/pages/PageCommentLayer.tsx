import { useLingui } from "@lingui/react/macro";
import type { PageRect } from "@rakazo/contracts";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { Button, FieldError, Input } from "@rakazo/ui-web";
import { useLayoutEffect, useRef, useState } from "react";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";
import "../ai/beautiful-ui.css";

const FIELD_WIDTH = 340;
const FIELD_HEIGHT = 108;
const EDGE = 8;
// The docked composer and the comment count above it cover this much of the page's bottom.
const DOCK = 96;

const boxStyle = ({ x, y, width, height }: PageRect) => ({
  left: x,
  top: y,
  width,
  height,
});

/**
 * What the owner sees over the page in comment mode, drawn in the frame's own pixels: a marker on
 * each queued block, a light shimmer over each block the bot is working on (its words stay
 * readable), and the note field pinned to
 * the block just picked. It takes clicks only on its own controls; the page underneath keeps the
 * rest.
 */
export function PageCommentLayer({ commenting }: { commenting: PageCommenting }) {
  const { t } = useLingui();
  const { comments, rects, pick, sending, applied } = commenting;
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Read where the field fits when it opens, and not again while it is open.
  useLayoutEffect(() => {
    if (layer.current) {
      setSize({ width: layer.current.clientWidth, height: layer.current.clientHeight });
    }
  }, [pick]);
  const queued = comments.flatMap((comment, index) => {
    const rect = rects[comment.id];
    return rect ? [{ comment, index, rect }] : [];
  });
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 overflow-clip print:hidden">
      {queued.map(({ comment, index, rect }) =>
        sending.includes(comment.id) ? (
          <div
            key={comment.id}
            role="status"
            aria-label={t`Changing this part of the page`}
            className="absolute rounded-xl border border-primary/40 bg-linear-to-r from-transparent from-35% via-primary/20 via-50% to-transparent to-65% bg-size-[300%_100%] motion-safe:animate-[bui-shimmer-text_1.6s_linear_infinite]"
            style={boxStyle(rect)}
          />
        ) : (
          <div key={comment.id}>
            <div
              aria-hidden="true"
              className="absolute rounded-xl border border-primary/40 bg-primary/5"
              style={boxStyle(rect)}
            />
            <button
              type="button"
              aria-label={t`Comment ${index + 1}: ${comment.note}`}
              onClick={() => commenting.edit(comment.id)}
              className="pointer-events-auto absolute flex size-6 items-center justify-center rounded-full bg-primary text-label font-semibold text-primary-foreground shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              style={{
                left: Math.max(EDGE / 2, rect.x + rect.width - 12),
                // Stays in view while the block does; leaves with it once it has scrolled away.
                top:
                  rect.y + rect.height > EDGE * 2 ? Math.max(EDGE / 2, rect.y - 12) : rect.y - 12,
              }}
            >
              {index + 1}
            </button>
          </div>
        ),
      )}
      {applied !== null ? (
        <div
          role="status"
          className="absolute inset-x-0 top-2 flex justify-center px-3 motion-safe:animate-in motion-safe:fade-in"
        >
          <div className="flex max-w-full items-baseline gap-2 rounded-full border bg-popover px-3 py-1.5 text-body-sm text-popover-foreground shadow-md">
            <span className="shrink-0 font-medium">{t`Changed the page`}</span>
            {applied ? <span className="truncate text-muted-foreground">{applied}</span> : null}
          </div>
        </div>
      ) : null}
      {pick ? <NoteField commenting={commenting} size={size} /> : null}
    </div>
  );
}

function NoteField({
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
  const width = Math.min(FIELD_WIDTH, Math.max(0, size.width - EDGE * 2));
  const lowest = size.height - DOCK - FIELD_HEIGHT;
  const below = rect.y + rect.height + EDGE <= lowest;
  const left = Math.min(Math.max(EDGE, rect.x), Math.max(EDGE, size.width - width - EDGE));
  const top = below
    ? rect.y + rect.height + EDGE
    : Math.min(lowest, Math.max(EDGE, rect.y - FIELD_HEIGHT - EDGE));
  const ready = note.trim().length > 0;
  const full = commenting.full && !editing;
  return (
    <>
      <div
        aria-hidden="true"
        className="absolute rounded-xl border-2 border-primary bg-primary/10"
        style={boxStyle(rect)}
      />
      <form
        className="pointer-events-auto absolute flex flex-col gap-2 rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg"
        style={{ left, top, width }}
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !full) commenting.add(note);
        }}
      >
        {pick.label || pick.anchor.quote ? (
          <p className="truncate px-1 text-label text-muted-foreground">
            {pick.anchor.quote ?? pick.label}
          </p>
        ) : null}
        <Input
          autoFocus
          aria-label={t`Your comment`}
          placeholder={t`What should change here?`}
          value={note}
          maxLength={PAGE_COMMENT_NOTE_MAX_LENGTH}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
              // Closes the field only; Escape again leaves comment mode.
              event.stopPropagation();
              commenting.cancelPick();
            }
          }}
        />
        <div className="flex items-center justify-between gap-2">
          {editing ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-destructive"
              onClick={() => commenting.remove(editing)}
            >
              {t`Delete`}
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!ready || commenting.sending.length > 0}
              onClick={() => commenting.applyNow(note)}
            >
              {t`Change now`}
            </Button>
          )}
          <Button type="submit" size="xs" disabled={!ready || full}>
            {editing ? t`Save` : t`Add`}
          </Button>
        </div>
        {full ? (
          <FieldError>
            {t`This page has as many comments as it can hold. Send them first.`}
          </FieldError>
        ) : null}
      </form>
    </>
  );
}
