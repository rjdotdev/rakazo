import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import { X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";
import { chatFindOpen } from "../chat/chat-find-bar";
import { quoteExcerpt } from "./quote-excerpt";

/** One quote waiting above the composer, as its strip shows it. */
export type QuoteCard = {
  /** Keeps strips apart across edits; the same words can be quoted from two messages. */
  id: string;
  excerpt: string;
  /** Who said the quoted words, when that is known. */
  author?: string;
  comment?: string;
};

/**
 * The quotes of the reply as strips stacked above the message field, first quote on top, with no
 * limit on how many; `QuoteStripsFooter` counts them below the field. Clicking a strip edits its reply in place; its x drops just that quote, and
 * Escape drops them all.
 */
export function QuoteStrips({
  cards,
  onRemove,
  onSetComment,
  onCancel,
  focusField,
  accent,
}: {
  cards: readonly QuoteCard[];
  /** Drops one quote by its place. */
  onRemove: (index: number) => void;
  /** Sets a quote's reply by its place; an empty one leaves the quote alone. */
  onSetComment: (index: number, comment: string) => void;
  onCancel: () => void;
  focusField: () => void;
  /** The bot's colour, as your messages to it wear it; the reply marks take it. */
  accent?: { background: string; foreground: string };
}) {
  const { t } = useLingui();
  // On window and bubbling, so the comment pill (document, capture) and a strip's own field
  // close first and keep the quotes. The find bar listens on window too, and may have opened
  // after the quotes.
  useEventListener(window, "keydown", (event) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !chatFindOpen(document) &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      onCancel();
    }
  });
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // After a removal, the strip whose x takes the focus, or null for the message field.
  const refocus = useRef<{ id: string | null } | null>(null);
  const ids = cards.map((card) => card.id).join("\n");
  const shownIds = useRef(ids);
  useEffect(() => {
    if (shownIds.current === ids) return;
    const shown = new Set(shownIds.current.split("\n"));
    shownIds.current = ids;
    const strip = (id: string) =>
      [...(list.current?.children ?? [])].find(
        (child) => child instanceof HTMLElement && child.dataset.stripId === id,
      );
    const added = ids.split("\n").findLast((id) => !shown.has(id));
    if (added) strip(added)?.scrollIntoView?.({ block: "nearest" });
    const next = refocus.current;
    refocus.current = null;
    if (!next) return;
    const remove = (next.id ? strip(next.id) : undefined)?.querySelector<HTMLElement>(
      '[data-testid="quote-strip-remove"]',
    );
    if (remove) remove.focus();
    else focusField();
  }, [ids, focusField]);
  return (
    // The composer's top overlaps the transcript, so the strips need their own backdrop.
    <div
      className="rk-quote-strips mb-2 rounded-lg bg-background"
      style={
        accent
          ? ({
              "--chat-user": accent.background,
              "--chat-user-foreground": accent.foreground,
            } as CSSProperties)
          : undefined
      }
    >
      <ul
        ref={list}
        aria-label={t`Quotes`}
        data-testid="quote-strips"
        // The padding keeps the strips' focus rings clear of the scroll edge; the margin undoes it.
        className="-m-1 flex max-h-[max(40dvh,9.5rem)] list-none flex-col gap-2 overflow-y-auto p-1"
      >
        {cards.map((card, index) => (
          <QuoteStrip
            key={card.id}
            card={card}
            editing={editing === card.id}
            onStartEdit={() => setEditing(card.id)}
            onEndEdit={(comment, then) => {
              setEditing((current) => (current === card.id ? null : current));
              if (comment !== null) onSetComment(index, comment);
              if (then === "field") focusField();
            }}
            onRemove={() => {
              refocus.current = { id: cards[index + 1]?.id ?? null };
              onRemove(index);
            }}
          />
        ))}
      </ul>
    </div>
  );
}

/** How many quotes the reply holds and how many have a reply, under the message field. */
export function QuoteStripsFooter({ cards }: { cards: readonly QuoteCard[] }) {
  const { t } = useLingui();
  const replies = cards.filter((card) => card.comment).length;
  const quotes = plural(cards.length, { one: "# quote", other: "# quotes" });
  return (
    <p
      data-testid="quote-strips-footer"
      className="m-0 mt-3 flex flex-wrap items-center gap-x-2 ps-3.5 text-body-sm text-muted-foreground"
    >
      <span>{quotes}</span>
      {replies > 0 && (
        <>
          <FooterDot /> <span>{t`${replies} with reply`}</span>
        </>
      )}
      <FooterDot /> <span>{t`click a quote to edit its reply`}</span>
    </p>
  );
}

function FooterDot() {
  return <span aria-hidden className="size-1 shrink-0 rounded-full bg-muted-foreground/50" />;
}

function QuoteStrip({
  card,
  editing,
  onStartEdit,
  onEndEdit,
  onRemove,
}: {
  card: QuoteCard;
  editing: boolean;
  onStartEdit: () => void;
  /** Closes the field; a comment to save, or null to keep the reply as it was. */
  onEndEdit: (comment: string | null, focus: "field" | "strip" | "none") => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const excerpt = quoteExcerpt(card.excerpt);
  const [draft, setDraft] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLLIElement>(null);
  // The field grows as it is typed in, so it keeps scrolling into the list's view.
  useEffect(() => {
    if (editing) strip.current?.scrollIntoView?.({ block: "nearest" });
  }, [editing, draft]);
  // Set once Enter or Escape closed the field, so the blur that follows does not save again.
  const closed = useRef(false);
  const finish = (save: boolean, focus: "field" | "strip" | "none") => {
    if (closed.current) return;
    closed.current = true;
    const comment = draft.trim();
    onEndEdit(save && comment !== (card.comment ?? "") ? comment : null, focus);
    if (focus === "strip") editButton.current?.focus();
  };
  return (
    <li
      ref={strip}
      data-testid="quote-strip"
      data-strip-id={card.id}
      data-editing={editing ? "" : undefined}
      className="rk-quote-strip relative rounded-lg border border-border bg-background px-3 py-2.5 text-body-sm dark:bg-card"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          ref={editButton}
          type="button"
          data-testid="quote-strip-edit"
          aria-label={t`Edit reply to quote: ${excerpt}`}
          onClick={() => {
            if (editing) return;
            closed.current = false;
            setDraft(card.comment ?? "");
            onStartEdit();
          }}
          // The button stretches over the whole strip, so a click anywhere on it edits the reply.
          className="min-w-0 flex-1 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          <span data-testid="quote-strip-quote" className="block truncate" dir="auto">
            {card.author ? (
              <span className="font-semibold text-muted-foreground">{card.author}: </span>
            ) : null}
            <span className="text-faint-foreground">{`\u201c${excerpt}\u201d`}</span>
          </span>
        </button>
        {card.comment ? (
          <span
            data-testid="quote-strip-tag"
            className="rk-quote-strip-tag inline-flex shrink-0 items-center rounded-full px-1.5 text-caption"
          >
            {t`With reply`}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          data-testid="quote-strip-remove"
          aria-label={t`Remove quote: ${excerpt}`}
          onClick={onRemove}
          className="relative -my-1 -me-1.5 shrink-0 text-muted-foreground"
        >
          <X strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
      {editing ? (
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the field opens because the strip was just picked
          autoFocus
          rows={1}
          value={draft}
          maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
          aria-label={t`Reply to quote: ${excerpt}`}
          placeholder={t`Reply to this quote…`}
          onChange={(event) =>
            setDraft(event.target.value.slice(0, REPLY_QUOTE_COMMENT_MAX_LENGTH))
          }
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
              // The quotes stay: Escape only closes this field.
              event.preventDefault();
              finish(false, "strip");
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              finish(true, "field");
            }
          }}
          onBlur={() => finish(true, "none")}
          className="rk-quote-strip-reply relative mt-1.5 block w-full resize-none bg-transparent ps-2.5 text-body text-foreground outline-none field-sizing-content placeholder:text-muted-foreground"
          dir="auto"
        />
      ) : card.comment ? (
        <p
          data-testid="quote-strip-reply"
          className="rk-quote-strip-reply m-0 mt-1.5 line-clamp-2 break-words ps-2.5 text-body text-foreground"
          dir="auto"
        >
          {card.comment}
        </p>
      ) : null}
    </li>
  );
}
