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
import { cn } from "@rakazo/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { useArtifactImage } from "../../../lib/pages/use-artifact-image";
import { useNearViewport } from "../../../lib/use-near-viewport";
import {
  cardExcerpt,
  QuoteCardBody,
  QuoteCardList,
  quoteCardControl,
  quoteCardFrame,
  quoteCardInner,
} from "../composer/quote-card-parts";
import { QuoteStack, useQuoteStackExpanded } from "../composer/quote-stack";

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

export function ReplyLine({
  message,
  fallbackText,
  target,
  author,
  extraAuthor,
  canJumpToExtra,
  onJump,
}: {
  message: ThreadMessage;
  fallbackText?: string;
  target?: ArtifactTarget;
  author: string;
  /**
   * Who wrote a further quoted message, for the cards after the first, by its place among them;
   * undefined when that cannot be told, and the card then names no one.
   */
  extraAuthor?: (quote: ExtraReplyQuote, index: number) => string | undefined;
  /**
   * Whether a further quote's source can be jumped to, by its place among them. The saved quote
   * does not say if its source was deleted or sits in another thread, so only a source that is
   * loaded counts; the others stay plain cards. Without it every further quote is a jump.
   */
  canJumpToExtra?: (quote: ExtraReplyQuote, index: number) => boolean;
  /** `quote` is the selected passage the card quotes; a plain reply names the message only. */
  onJump?: (id: string, quote?: string) => void;
}) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useQuoteStackExpanded(message.id);
  // Peer receipts use internal reply links for routing; their bodies belong in the peer view.
  if (isPeerReceiptBlocks(message.blocks) || isPageOriginReply(message)) return null;
  const extraQuotes = message.extraReplyQuotes ?? [];
  if (!message.replyToMessageId && message.replyQuote == null && !extraQuotes.length) return null;
  const unavailable = message.replyPreview === null || !message.replyToMessageId;
  const attachment = message.replyPreview?.attachment;
  const text = replyLineLabel(message, fallbackText, {
    photo: t`Photo`,
    attachment: t`Attachment`,
  });
  // The accessible name keeps a shorter excerpt than the card, which clips the rest itself.
  const nameOf = (words: string) => cardExcerpt(words).slice(0, 120);
  const excerpt = nameOf(text);
  // A card is the control that jumps to the message the quote came from; the same testid marks
  // its words in the first quote and in every further one.
  const quoted = message.replyQuote != null;
  const jumpCard = cn(quoteCardInner, quoteCardControl, "w-full pe-2.5");
  const side = message.role === "user" ? "items-end" : "items-start";
  const plainCards =
    unavailable || (canJumpToExtra && extraQuotes.some((quote, i) => !canJumpToExtra(quote, i)));
  const thumbnail =
    attachment?.kind === "image" && target ? (
      <ReplyThumbnail attachment={attachment} target={target} lazy />
    ) : null;
  // What the stack shows of each card while it rests: the words, never a control.
  const stackTestIds = { textTestId: "quote-stack-text", commentTestId: "quote-stack-comment" };
  const stackCards = [
    unavailable ? (
      <QuoteCardBody
        key="first"
        excerpt={t`Original message unavailable`}
        comment={message.replyQuoteComment}
        {...stackTestIds}
      />
    ) : (
      <QuoteCardBody
        key="first"
        excerpt={cardExcerpt(text)}
        label={author}
        comment={message.replyQuoteComment}
        thumbnail={thumbnail}
        {...stackTestIds}
      />
    ),
    ...extraQuotes
      .slice(0, 2)
      .map((quote, index) => (
        <QuoteCardBody
          key={`${quote.messageId}:${index}`}
          excerpt={cardExcerpt(replyLineText(quote.text, undefined, ""))}
          label={extraAuthor?.(quote, index)}
          comment={quote.comment}
          {...stackTestIds}
        />
      )),
  ];
  const row = (
    <QuoteCardList
      label={t`Quotes`}
      testId="reply-quote-cards"
      className="mb-1"
      focusable={Boolean(plainCards)}
    >
      <li className={quoteCardFrame}>
        {unavailable ? (
          <div data-testid="reply-parent-preview" className={cn(quoteCardInner, "pe-2.5")}>
            <QuoteCardBody
              excerpt={t`Original message unavailable`}
              comment={message.replyQuoteComment}
              commentTestId="reply-quote-comment"
            />
          </div>
        ) : (
          <button
            type="button"
            data-testid="reply-parent-preview"
            aria-label={
              quoted
                ? t`Jump to original message: ${excerpt}`
                : t`Jump to replied message: ${excerpt}`
            }
            onClick={() => {
              if (!message.replyToMessageId) return;
              // Only a text selection has a passage to show; replying to a whole message does not.
              if (message.replyQuote?.trim())
                onJump?.(message.replyToMessageId, message.replyQuote);
              else onJump?.(message.replyToMessageId);
            }}
            className={jumpCard}
          >
            <QuoteCardBody
              excerpt={cardExcerpt(text)}
              label={author}
              comment={message.replyQuoteComment}
              textTestId={quoted ? "quote-jump" : "quote-card-text"}
              commentTestId="reply-quote-comment"
              thumbnail={thumbnail}
            />
          </button>
        )}
      </li>
      {extraQuotes.map((quote, index) => {
        const label = replyLineText(quote.text, undefined, "");
        const quoteAuthor = extraAuthor?.(quote, index);
        const words = cardExcerpt(label);
        return (
          // The same text can be quoted twice from different messages, so the place keeps keys apart.
          <li key={`${quote.messageId}:${index}`} className={quoteCardFrame}>
            {canJumpToExtra && !canJumpToExtra(quote, index) ? (
              <div data-testid="reply-extra-preview" className={cn(quoteCardInner, "pe-2.5")}>
                <QuoteCardBody
                  excerpt={words}
                  label={quoteAuthor}
                  comment={quote.comment}
                  commentTestId="reply-quote-comment"
                />
              </div>
            ) : (
              <button
                type="button"
                data-testid="reply-extra-preview"
                aria-label={t`Jump to original message: ${nameOf(label)}`}
                onClick={() => onJump?.(quote.messageId, quote.text)}
                className={jumpCard}
              >
                <QuoteCardBody
                  excerpt={words}
                  label={quoteAuthor}
                  comment={quote.comment}
                  textTestId="quote-jump"
                  commentTestId="reply-quote-comment"
                />
              </button>
            )}
          </li>
        );
      })}
    </QuoteCardList>
  );
  const count = 1 + extraQuotes.length;
  // The wrapper aligns in the frame's direction; each card keeps its own text direction. An open
  // row of several widens the bubble's frame to its limit, the width its cards are sized by.
  return (
    <div
      className={cn(
        "flex flex-col",
        side,
        count > 1 && expanded && "rk-quote-row-frame w-screen max-w-full",
      )}
    >
      <QuoteStack
        count={count}
        cards={stackCards}
        row={row}
        expanded={expanded}
        onExpandedChange={setExpanded}
      />
    </div>
  );
}
