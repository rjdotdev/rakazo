import { useLingui } from "@lingui/react/macro";
import type { PageComments } from "@rakazo/chat-ui/page-comments";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { Button, Input } from "@rakazo/ui-web";
import { ArrowUp } from "lucide-react";
import { useState } from "react";
import { authClient } from "../../lib/auth/auth";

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

export function PageCommentLayer({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const { pick } = commenting;
  const [note, setNote] = useState("");
  if (!pick) return null;
  const { rect } = pick;
  const width = `min(100% - 16px, ${Math.max(300, Math.min(560, rect.width))}px)`;
  const left = `clamp(8px, ${rect.x}px, 100% - ${width} - 8px)`;
  const top = `clamp(8px, ${rect.y + rect.height + 2}px, 100% - 108px)`;
  const ready = note.trim().length > 0;
  const { full } = commenting;
  return (
    <form
      className="pointer-events-auto absolute flex items-center gap-2 rounded-full border bg-popover p-2 pr-2 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
      style={{ left, top, width, height: 44 }}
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
        type="submit"
        size="icon"
        className="shrink-0 rounded-full"
        aria-label={t`Add a comment`}
        disabled={!ready || full}
      >
        <ArrowUp size={16} strokeWidth={2.2} />
      </Button>
    </form>
  );
}
