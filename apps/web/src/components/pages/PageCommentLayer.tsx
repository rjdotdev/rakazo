import { useLingui } from "@lingui/react/macro";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { Button, Input } from "@rakazo/ui-web";
import { ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { authClient } from "../../lib/auth/auth";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";

const BAR_WIDTH = { min: 300, max: 560 };
const BAR_HEIGHT = 44;
// How far the frame's outline stands off the block it marks: the bar sits on that edge.
// The bar starts just under the block's content, so it crosses the outline and covers no text.
const BELOW = 2;
const EDGE = 8;
// The docked composer covers this much of the page's bottom.
const DOCK = 64;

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
 * input bar pinned to the block just picked. The frame draws the outlines, the badges and the
 * skeletons itself, in the page's accent. This takes clicks only on its own controls.
 */
export function PageCommentLayer({ commenting }: { commenting: PageCommenting }) {
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { pick } = commenting;
  // Read where the bar fits when it opens, and not again while it is open.
  useLayoutEffect(() => {
    if (layer.current) {
      setSize({ width: layer.current.clientWidth, height: layer.current.clientHeight });
    }
  }, [pick]);
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 overflow-clip print:hidden">
      {pick ? <NoteBar commenting={commenting} size={size} /> : null}
    </div>
  );
}

/** One floating pill on the block's bottom edge: one line and a round button that queues the note. */
function NoteBar({
  commenting,
  size,
}: {
  commenting: PageCommenting;
  size: { width: number; height: number };
}) {
  const { t } = useLingui();
  const { pick } = commenting;
  const [note, setNote] = useState("");
  if (!pick) return null;
  const { rect } = pick;
  const room = Math.max(0, size.width - EDGE * 2);
  const width = Math.min(room, Math.min(BAR_WIDTH.max, Math.max(BAR_WIDTH.min, rect.width)));
  const left = Math.min(Math.max(EDGE, rect.x), Math.max(EDGE, size.width - width - EDGE));
  const lowest = size.height - DOCK - BAR_HEIGHT;
  const top = Math.min(lowest, Math.max(EDGE, rect.y + rect.height + BELOW));
  const ready = note.trim().length > 0;
  const { full } = commenting;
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
        placeholder={t`Add a comment…`}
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
      <Button
        type="button"
        size="icon"
        className="shrink-0 rounded-full"
        aria-label={t`Add a comment`}
        disabled={!ready || full}
        onClick={() => commenting.add(note)}
      >
        <ArrowUp size={16} strokeWidth={2.2} />
      </Button>
    </form>
  );
}
