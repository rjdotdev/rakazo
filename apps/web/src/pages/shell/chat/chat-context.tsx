import { useLingui } from "@lingui/react/macro";
import type { ExtraReplyQuote, ReplyPreview, ThreadMessage } from "@rakazo/contracts";
import { EXTRA_REPLY_QUOTES_MAX } from "@rakazo/contracts";
import {
  formatTimeSeparator,
  isPageOriginReply,
  isPeerReceiptBlocks,
  replyAttachment,
  replyLabel,
  replyLineText,
} from "@rakazo/core";
import { cn } from "@rakazo/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { useArtifactImage } from "../../../lib/pages/use-artifact-image";
import { previewMessageText } from "./chat-shared";

function ReplyThumbnail({
  attachment,
  target,
  lazy = false,
}: {
  lazy?: boolean;
  attachment: NonNullable<ReplyPreview["attachment"]>;
  target: ArtifactTarget;
}) {
  const [visible, setVisible] = useState(!lazy);
  const container = useRef<HTMLSpanElement>(null);
  const src = useArtifactImage(target, attachment.artifactId, visible);
  useEffect(() => {
    if (!lazy) return;
    const element = container.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [lazy]);
  return (
    <span
      ref={container}
      aria-hidden="true"
      className="size-8 shrink-0 overflow-hidden rounded-md bg-muted"
    >
      {src ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

export function TimeSeparator({ createdAt, locale }: { createdAt: string; locale: string }) {
  const { t } = useLingui();
  return (
    <h3
      data-testid="time-separator"
      className="mt-5 select-none text-center text-label font-normal text-muted-foreground"
    >
      {formatTimeSeparator(createdAt, locale, { today: t`Today`, yesterday: t`Yesterday` })}
    </h3>
  );
}

/** Marks where the messages the user hadn't seen yet begin. */
export function UnreadDivider({ afterSeparator = false }: { afterSeparator?: boolean }) {
  const { t } = useLingui();
  return (
    <div
      data-testid="unread-divider"
      className={`flex select-none items-center gap-2.5 pb-2 ${afterSeparator ? "pt-0" : "pt-3.5"}`}
    >
      <span aria-hidden="true" className="h-px flex-1 bg-unread opacity-50" />
      <span className="text-label font-semibold uppercase tracking-[0.5px] text-unread">
        <span aria-hidden="true">{t`New`}</span>
        <span className="sr-only">{t`New messages`}</span>
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-unread opacity-50" />
    </div>
  );
}

export function ComposerReplyPreview({
  author,
  text,
  quote,
  attachment,
  target,
  onDismiss,
  onEscape = onDismiss,
  dismissLabel,
}: {
  author: string;
  text: string;
  quote?: string | null;
  attachment?: ReplyPreview["attachment"];
  target?: ArtifactTarget;
  onDismiss: () => void;
  /** Escape cancels the whole reply; a stacked quote's own button drops only that quote. */
  onEscape?: (() => void) | null;
  dismissLabel?: string;
}) {
  const { t } = useLingui();
  // Subscribed again whenever onEscape changes, so it stays after Escape handlers mounted since.
  useEffect(() => {
    if (!onEscape) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        event.preventDefault();
        onEscape();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEscape]);
  return (
    <div
      data-testid="reply-chip"
      className="mb-2 flex items-center gap-2 rounded-xl border border-border bg-muted px-3 py-1.5 text-body-sm"
    >
      {attachment?.kind === "image" && target ? (
        <ReplyThumbnail attachment={attachment} target={target} />
      ) : null}
      <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
        <span className="font-medium">{author}</span>:{" "}
        {replyLabel(quote, text, attachment, { photo: t`Photo`, attachment: t`Attachment` })}
      </span>
      <button
        type="button"
        aria-label={dismissLabel ?? t`Cancel reply`}
        onClick={onDismiss}
        className="shrink-0 text-muted-foreground hover:text-foreground"
      >
        <X size={13} strokeWidth={2} />
      </button>
    </div>
  );
}

/** The first quote and every one stacked after it, as the server accepts them on one reply. */
const QUOTES_PER_REPLY = EXTRA_REPLY_QUOTES_MAX + 1;

/** The quoted message's chip, then one chip per stacked excerpt; Escape cancels them all. */
export function ComposerReplyStack({
  author,
  message,
  quote,
  extras,
  target,
  onRemove,
  onCancel,
}: {
  author: string;
  message: ThreadMessage;
  quote?: string | null;
  extras: ReadonlyArray<{ message: ThreadMessage; text: string; author: string }>;
  target: ArtifactTarget;
  /** Drops one quote by its place: 0 is the first, then the stacked ones in order. */
  onRemove: (index: number) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  return (
    <>
      <ComposerReplyPreview
        author={author}
        text={previewMessageText(message)}
        quote={quote}
        attachment={replyAttachment(message.blocks)}
        target={target}
        dismissLabel={extras.length ? t`Remove quote` : undefined}
        onDismiss={() => (extras.length ? onRemove(0) : onCancel())}
        onEscape={onCancel}
      />
      {extras.map((extra, index) => (
        <ComposerReplyPreview
          key={`${extra.message.id}:${index}`}
          author={extra.author}
          text={previewMessageText(extra.message)}
          quote={extra.text}
          dismissLabel={t`Remove quote`}
          onDismiss={() => onRemove(index + 1)}
          onEscape={null}
        />
      ))}
      {extras.length >= EXTRA_REPLY_QUOTES_MAX ? (
        // Further selections are ignored once the stack is full; say so instead of doing nothing.
        <p
          data-testid="reply-stack-limit"
          role="status"
          className="mb-2 px-3 text-label text-muted-foreground"
        >
          {t`Up to ${QUOTES_PER_REPLY} quotes per reply`}
        </p>
      ) : null}
    </>
  );
}

export function ReplyLine({
  message,
  fallbackText,
  target,
  author,
  extraAuthor,
  onJump,
}: {
  message: ThreadMessage;
  fallbackText?: string;
  target?: ArtifactTarget;
  author: string;
  /**
   * Who wrote a further quoted message, for the lines after the first, by its place among them;
   * undefined when that cannot be told, and the line then names no one.
   */
  extraAuthor?: (quote: ExtraReplyQuote, index: number) => string | undefined;
  onJump?: (id: string) => void;
}) {
  const { t } = useLingui();
  // Peer receipts use internal reply links for routing; their bodies belong in the peer view.
  if (isPeerReceiptBlocks(message.blocks) || isPageOriginReply(message)) return null;
  const extraQuotes = message.extraReplyQuotes ?? [];
  if (!message.replyToMessageId && message.replyQuote == null && !extraQuotes.length) return null;
  const unavailable = message.replyPreview === null || !message.replyToMessageId;
  const attachment = message.replyPreview?.attachment;
  const text = replyLabel(
    message.replyQuote,
    message.replyPreview?.text || (attachment ? undefined : fallbackText),
    attachment,
    { photo: t`Photo`, attachment: t`Attachment` },
  );
  const excerpt = text.replace(/\s+/gu, " ").slice(0, 120);
  const quoteButton =
    "mb-1 flex min-w-0 max-w-full items-center gap-1 text-start text-label text-muted-foreground hover:text-foreground";
  // The wrapper aligns in the frame's direction; the quote keeps its own text direction.
  return (
    <div className={cn("flex flex-col", message.role === "user" ? "items-end" : "items-start")}>
      {unavailable ? (
        <div
          data-testid="reply-parent-preview"
          className="mb-1 truncate text-label text-muted-foreground"
        >{t`Original message unavailable`}</div>
      ) : (
        <button
          type="button"
          data-testid="reply-parent-preview"
          aria-label={t`Jump to replied message: ${excerpt}`}
          onClick={() => {
            if (message.replyToMessageId) onJump?.(message.replyToMessageId);
          }}
          className={quoteButton}
          dir="auto"
        >
          <span aria-hidden="true">↩ </span>
          {attachment?.kind === "image" && target ? (
            <ReplyThumbnail attachment={attachment} target={target} lazy />
          ) : null}
          <span className="min-w-0 truncate">
            {author}: {text}
          </span>
        </button>
      )}
      {extraQuotes.map((quote, index) => {
        const label = replyLineText(quote.text, undefined, "");
        const quoteAuthor = extraAuthor?.(quote, index);
        return (
          <button
            // The same text can be quoted twice from different messages, so the place keeps keys apart.
            key={`${quote.messageId}:${index}`}
            type="button"
            data-testid="reply-extra-preview"
            aria-label={t`Jump to replied message: ${label.slice(0, 120)}`}
            onClick={() => onJump?.(quote.messageId)}
            className={quoteButton}
            dir="auto"
          >
            <span aria-hidden="true">↩ </span>
            <span className="min-w-0 truncate">
              {quoteAuthor ? `${quoteAuthor}: ${label}` : label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
