import { useLingui } from "@lingui/react/macro";
import type { ExtraReplyQuote, ReplyPreview, ThreadMessage } from "@rakazo/contracts";
import {
  formatTimeSeparator,
  isPageOriginReply,
  isPeerReceiptBlocks,
  replyLabel,
  replyLineLabel,
  replyLineText,
} from "@rakazo/core";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { useArtifactImage } from "../../../lib/pages/use-artifact-image";
import { useNearViewport } from "../../../lib/use-near-viewport";
import { quoteExcerpt } from "../composer/quote-excerpt";

function ReplyThumbnail({
  attachment,
  target,
  lazy = false,
}: {
  lazy?: boolean;
  attachment: NonNullable<ReplyPreview["attachment"]>;
  target: ArtifactTarget;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const visible = useNearViewport(container, lazy);
  const src = useArtifactImage(target, attachment.artifactId, visible);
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

/** Whether a message shows the quotes or the message it replies to. */
export function hasReplyLine(message: ThreadMessage): boolean {
  // Peer receipts use internal reply links for routing; their bodies belong in the peer view.
  if (isPeerReceiptBlocks(message.blocks) || isPageOriginReply(message)) return false;
  return Boolean(
    message.replyToMessageId || message.replyQuote != null || message.extraReplyQuotes?.length,
  );
}

/**
 * One quote inside a sent bubble: the quoted words on one line, which jump to where they were
 * taken from, and the reply to them under a bar in the chat's colour.
 */
function QuoteWell({
  testId,
  textTestId,
  words,
  quoted,
  comment,
  thumbnail,
  jumpLabel,
  onJump,
}: {
  testId: string;
  textTestId: string;
  words: string;
  /** A passage someone picked, shown in quotation marks; a whole message is shown bare. */
  quoted: boolean;
  comment?: string | null;
  thumbnail?: ReactNode;
  jumpLabel: string;
  /** Without it the words are plain text: the source cannot be reached. */
  onJump?: () => void;
}) {
  const line = (
    <>
      {thumbnail}
      <span className="rk-quote-well-quote min-w-0 flex-1 truncate text-body-sm" dir="auto">
        {quoted ? "\u201c" : null}
        <span data-testid={textTestId}>{words}</span>
        {quoted ? "\u201d" : null}
      </span>
    </>
  );
  return (
    <li className="rk-quote-well min-w-0 rounded-xl px-3 py-2.5">
      {onJump ? (
        <button
          type="button"
          data-testid={testId}
          aria-label={jumpLabel}
          onClick={onJump}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md text-start outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {line}
        </button>
      ) : (
        <div data-testid={testId} className="flex min-w-0 items-center gap-2">
          {line}
        </div>
      )}
      {comment ? (
        <p
          data-testid="reply-quote-comment"
          className="rk-quote-well-reply m-0 mt-1.5 line-clamp-3 break-words ps-2.5 text-body"
          dir="auto"
        >
          {comment}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The quotes of a sent reply, as wells stacked in their order inside its bubble, above its words.
 */
export function ReplyLine({
  message,
  fallbackText,
  target,
  surface,
  canJumpToExtra,
  onJump,
}: {
  message: ThreadMessage;
  fallbackText?: string;
  target?: ArtifactTarget;
  /** "accent" on my own bubble, which wears the chat's colour; the wells darken it. */
  surface?: "accent";
  /**
   * Whether a further quote's source can be jumped to, by its place among them. The saved quote
   * does not say if its source was deleted or sits in another thread, so only a source that is
   * loaded counts; the others stay plain text. Without it every further quote is a jump.
   */
  canJumpToExtra?: (quote: ExtraReplyQuote, index: number) => boolean;
  /** `quote` is the selected passage the well quotes; a plain reply names the message only. */
  onJump?: (id: string, quote?: string) => void;
}) {
  const { t } = useLingui();
  if (!hasReplyLine(message)) return null;
  const extraQuotes = message.extraReplyQuotes ?? [];
  const unavailable = message.replyPreview === null || !message.replyToMessageId;
  const attachment = message.replyPreview?.attachment;
  const text = replyLineLabel(message, fallbackText, {
    photo: t`Photo`,
    attachment: t`Attachment`,
  });
  // The accessible name keeps a shorter excerpt than the well, which clips the rest itself.
  const nameOf = (words: string) => quoteExcerpt(words).slice(0, 120);
  const quoted = message.replyQuote != null;
  const replyTo = message.replyToMessageId;
  return (
    <ul
      aria-label={t`Quotes`}
      data-testid="reply-quote-wells"
      data-surface={surface}
      className="rk-quote-wells m-0 flex w-full min-w-0 list-none flex-col gap-2 p-0"
    >
      {unavailable ? (
        <QuoteWell
          testId="reply-parent-preview"
          textTestId="quote-card-text"
          words={t`Original message unavailable`}
          quoted={false}
          comment={message.replyQuoteComment}
          jumpLabel=""
        />
      ) : (
        <QuoteWell
          testId="reply-parent-preview"
          textTestId={quoted ? "quote-jump" : "quote-card-text"}
          words={quoteExcerpt(text)}
          quoted={quoted}
          comment={message.replyQuoteComment}
          thumbnail={
            attachment?.kind === "image" && target ? (
              <ReplyThumbnail attachment={attachment} target={target} lazy />
            ) : null
          }
          jumpLabel={
            quoted
              ? t`Jump to original message: ${nameOf(text)}`
              : t`Jump to replied message: ${nameOf(text)}`
          }
          onJump={() => {
            if (!replyTo) return;
            // Only a text selection has a passage to show; replying to a whole message does not.
            if (message.replyQuote?.trim()) onJump?.(replyTo, message.replyQuote);
            else onJump?.(replyTo);
          }}
        />
      )}
      {extraQuotes.map((quote, index) => {
        const label = replyLineText(quote.text, undefined, "");
        const reachable = !canJumpToExtra || canJumpToExtra(quote, index);
        return (
          <QuoteWell
            // The same text can be quoted twice from different messages, so the place keeps keys apart.
            key={`${quote.messageId}:${index}`}
            testId="reply-extra-preview"
            textTestId={reachable ? "quote-jump" : "quote-card-text"}
            words={quoteExcerpt(label)}
            quoted
            comment={quote.comment}
            jumpLabel={t`Jump to original message: ${nameOf(label)}`}
            onJump={reachable ? () => onJump?.(quote.messageId, quote.text) : undefined}
          />
        );
      })}
    </ul>
  );
}
