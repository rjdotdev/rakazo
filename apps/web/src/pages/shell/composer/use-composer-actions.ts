import { useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerStatus,
  LoginFieldInput,
  Me,
  MessageReaction,
  ThreadMessage,
  ThreadSnapshot,
} from "@rakazo/contracts";
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  attachmentSizeLabel,
  isAttachmentImageMimeType,
  messageTextFits,
  REPLY_QUOTE_COMMENT_MAX_LENGTH,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
} from "@rakazo/contracts";
import type { ComposerMention } from "@rakazo/core";
import {
  applyThreadSendReceipt,
  attachmentsForThread,
  canRetryRun,
  foldPeerReplies,
  inferAttachmentMimeType,
  isImageInputConfirmation,
  newClientId,
  resolveComposerSendPlan,
} from "@rakazo/core";
import type { RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readSeenRunErrorIds, rememberSeenRunErrorId } from "../../../lib/chat/run-error-storage";
import { setComposerUnsavedWork } from "../../../lib/composer/composer-draft";
import { scheduleFocusPrompt } from "../../../lib/composer/focus-prompt";
import {
  readFileAsBase64,
  revokePendingAttachmentPreviews,
  usePendingAttachmentPreviewCleanup,
} from "../../../lib/composer/pending-attachments";
import type { PendingSend } from "../../../lib/composer/pending-send";
import {
  newestMessageSeq,
  withoutDeliveredSends,
  withPendingSends,
} from "../../../lib/composer/pending-send";
import { canPrepareImage, prepareImage } from "../../../lib/composer/prepare-image";
import type { PageSession } from "../../../lib/pages/pages";
import { requestBrowserNotificationPermission } from "../../../lib/platform/browser-notifications";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { clearActiveThreadRuns, threadRunError } from "../../../lib/query/thread-events";
import { errorText } from "../../../lib/query/user-error";
import type { PendingAttachment } from "../chat/chat-shared";
import type { useShellNavigation } from "../use-shell-navigation";
import type { QuoteAnchor } from "./quote-comment-pill";

type ThreadRefresh = RefObject<(id: string) => Promise<ThreadSnapshot>>;

type RetryTarget = ({ botId: string; groupId?: never } | { groupId: string; botId?: never }) & {
  runId: string;
};
/** An excerpt picked from a message, waiting above the composer. */
export type QuoteDraft = { message: ThreadMessage; text: string; comment?: string };
const NO_QUOTES: readonly QuoteDraft[] = [];
/** The reply a send reads: the first quote (or a whole message) and the excerpts after it. */
type ArmedReply = {
  target: ThreadMessage | null;
  quote: string | null;
  /** The comment on the first quote. */
  comment: string | null;
  /** The pick the first quote came from; an extra's own draft object is its pick. */
  pick: object | null;
  extras: readonly QuoteDraft[];
};
/**
 * A quote by the pick it came from and what it holds, comment included: the same excerpt picked
 * again is a newer pick, and so is a comment edited while the send was in flight.
 */
const quoteKey = (message: ThreadMessage, text: string | null, comment?: string | null) =>
  JSON.stringify([message.id, text, comment || null]);
/** The comment as sent: trimmed, and absent when empty. */
const cleanComment = (comment: string) => comment.trim().slice(0, REPLY_QUOTE_COMMENT_MAX_LENGTH);

/**
 * What the composer sends and the chat actions beside it: attachments, replies, send, stop,
 * answers, reactions, and the errors they leave.
 */
export function useComposerActions({
  rpc,
  pageSession,
  activeId,
  inGroup,
  groupId,
  activeBotId,
  activeGroupId,
  botsRef,
  bootstrapMe,
  activeSnapshot,
  navigate,
  refreshBots,
  refreshThreadRef,
  refreshGroupThreadRef,
  updateSnapshot,
  terminalRunReceipts,
  computerRef,
  commitComputer,
  clearReadBoundary,
  flushPendingBrowserNotifications,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  /** The chat's open page, whose card a message sent from it replies to. */
  pageSession: PageSession;
  activeId: string | undefined;
  inGroup: boolean;
  groupId: string | undefined;
  activeBotId: RefObject<string | undefined>;
  activeGroupId: RefObject<string | undefined>;
  botsRef: RefObject<Bot[]>;
  bootstrapMe: Me | null | undefined;
  activeSnapshot: ThreadSnapshot | null;
  navigate: ReturnType<typeof useShellNavigation>["navigate"];
  refreshBots: () => Promise<void>;
  refreshThreadRef: ThreadRefresh;
  refreshGroupThreadRef: ThreadRefresh;
  updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => void;
  terminalRunReceipts: RefObject<Set<string>>;
  computerRef: RefObject<ComputerStatus | null>;
  commitComputer: (next: ComputerStatus | null) => void;
  clearReadBoundary: () => void;
  flushPendingBrowserNotifications: () => void;
}) {
  const { t, i18n } = useLingui();
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  usePendingAttachmentPreviewCleanup(pendingAttachments);
  const [replyTarget, setReplyTarget] = useState<ThreadMessage | null>(null);
  const [replyQuote, setReplyQuote] = useState<string | null>(null);
  const [replyQuoteComment, setReplyQuoteComment] = useState<string | null>(null);
  const [extraQuotes, setExtraQuotes] = useState<readonly QuoteDraft[]>(NO_QUOTES);
  const [replyPick, setReplyPick] = useState<object | null>(null);
  // The quote whose comment the pill is open on, by its place in the row.
  const [quoteCommentEdit, setQuoteCommentEdit] = useState<{
    index: number;
    anchor: QuoteAnchor;
  } | null>(null);
  const closeQuoteComment = useCallback(() => setQuoteCommentEdit(null), []);
  const editQuoteComment = useCallback(
    (index: number, anchor: QuoteAnchor) => setQuoteCommentEdit({ index, anchor }),
    [],
  );
  const [sending, setSending] = useState(false);
  const [pendingSends, setPendingSends] = useState<PendingSend[]>([]);
  const activeThreadKey = inGroup ? groupId : activeId;
  // Reselecting the same chat starts a new selection.
  const chatSelection = useRef({ threadKey: activeThreadKey, inGroup });
  if (
    chatSelection.current.threadKey !== activeThreadKey ||
    chatSelection.current.inGroup !== inGroup
  )
    chatSelection.current = { threadKey: activeThreadKey, inGroup };
  const activeMessages = activeSnapshot?.messages;
  // A send stays shown until the chat holds its stored message, whichever update brings it;
  // a seq that lands after its message arrived is checked against the messages already here.
  useEffect(() => {
    if (activeMessages)
      setPendingSends((current) => withoutDeliveredSends(current, activeMessages, activeThreadKey));
  }, [activeMessages, activeThreadKey, pendingSends]);
  // The open chat's transcript with its unconfirmed text sends shown last, or null with none.
  const meId = bootstrapMe?.userId;
  const pendingTranscript = useMemo(() => {
    if (!pendingSends.length || !activeSnapshot) return null;
    const { messages, threadId } = activeSnapshot;
    const shown = withPendingSends(messages, pendingSends, activeThreadKey, threadId, meId);
    return shown === messages ? null : foldPeerReplies(shown, { includePeerReceipts: true });
  }, [activeSnapshot, activeThreadKey, meId, pendingSends]);
  const [sentCount, setSentCount] = useState(0);
  useEffect(() => {
    setComposerUnsavedWork({ sending, attachments: pendingAttachments.length > 0 });
    return () => setComposerUnsavedWork({ sending: false, attachments: false });
  }, [sending, pendingAttachments.length]);
  const sendingRef = useRef(false);
  const [sendFailure, setSendFailure] = useState<{
    message: string;
    imageConfirmation: boolean;
  } | null>(null);
  // Counts real composer edits so a late rejection cannot confirm a newer draft.
  const draftEdits = useRef(0);
  const clearImageConfirmation = useCallback(() => {
    draftEdits.current += 1;
    setSendFailure((current) => (current?.imageConfirmation ? null : current));
  }, []);
  const imageConfirmation = sendFailure?.imageConfirmation === true;
  const sendError = sendFailure?.message ?? null;
  const setSendError = useCallback((message: string | null) => {
    setSendFailure(message === null ? null : { message, imageConfirmation: false });
  }, []);
  const uploadedSendArtifacts = useRef(new Map<string, WeakMap<File, string>>());
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dismissedRunErrorIds, setDismissedRunErrorIds] =
    useState<ReadonlySet<string>>(readSeenRunErrorIds);
  const focusPromptAbortRef = useRef<AbortController | null>(null);
  const focusPromptBotIdRef = useRef<string | null>(null);

  const activePendingAttachments = useMemo(
    () => attachmentsForThread(pendingAttachments, inGroup ? groupId : activeId),
    [activeId, groupId, inGroup, pendingAttachments],
  );
  // Keep the armed reply even when its parent leaves the loaded page: the
  // server resolves a paged-out target and degrades a deleted one to a plain
  // reply instead of failing the send.
  const activeReplyTarget = replyTarget;
  const activeReplyQuote = replyTarget ? replyQuote : null;
  const activeReplyQuoteComment = activeReplyQuote ? replyQuoteComment : null;
  // Further quotes only follow a first one that is itself an excerpt.
  const activeExtraQuotes = activeReplyQuote ? extraQuotes : NO_QUOTES;
  // The armed reply as one value: a newer pick of the same message with a
  // different excerpt is still a newer pick.
  const armedReply = useRef<ArmedReply>({
    target: activeReplyTarget,
    quote: activeReplyQuote,
    comment: activeReplyQuoteComment,
    pick: replyPick,
    extras: activeExtraQuotes,
  });
  armedReply.current = {
    target: activeReplyTarget,
    quote: activeReplyQuote,
    comment: activeReplyQuoteComment,
    pick: replyPick,
    extras: activeExtraQuotes,
  };
  const clearReply = useCallback(() => {
    setReplyTarget(null);
    setReplyQuote(null);
    setReplyQuoteComment(null);
    setReplyPick(null);
    setQuoteCommentEdit(null);
    setExtraQuotes(NO_QUOTES);
  }, []);
  /**
   * Drops the quotes a send carried. Ones picked while it was in flight stay armed for the
   * next message, the first of them leading the reply.
   */
  const clearSentReply = useCallback(
    (sent: ArmedReply) => {
      const armed = armedReply.current;
      if (!sent.target || !armed.target) return;
      const carried = [
        { pick: sent.pick, key: quoteKey(sent.target, sent.quote, sent.comment) },
        ...sent.extras.map((quote) => ({
          pick: quote,
          key: quoteKey(quote.message, quote.text, quote.comment),
        })),
      ];
      const wasSent = (pick: object | null, key: string) =>
        carried.some((quote) => quote.pick === pick && quote.key === key);
      const kept = [
        !wasSent(armed.pick, quoteKey(armed.target, armed.quote, armed.comment)),
        ...armed.extras.map(
          (quote) => !wasSent(quote, quoteKey(quote.message, quote.text, quote.comment)),
        ),
      ];
      const keptFirst = kept[0];
      const keptExtras = armed.extras.filter((_, place) => kept[place + 1]);
      // An open comment on a quote picked meanwhile stays open, on that quote's new place.
      setQuoteCommentEdit((edit) => {
        if (!edit || !kept[edit.index]) return null;
        const index = kept.slice(0, edit.index).filter(Boolean).length;
        return index === edit.index ? edit : { ...edit, index };
      });
      if (keptFirst) {
        if (keptExtras.length !== armed.extras.length) setExtraQuotes(keptExtras);
        return;
      }
      const [lead, ...rest] = keptExtras;
      if (!lead) {
        clearReply();
        return;
      }
      setReplyTarget(lead.message);
      setReplyQuote(lead.text);
      setReplyQuoteComment(lead.comment ?? null);
      setReplyPick(lead);
      setExtraQuotes(rest);
    },
    [clearReply],
  );
  /** A reply to a whole message quotes nothing, so it takes the place of any quotes. */
  const replyToMessage = useCallback((message: ThreadMessage) => {
    setReplyTarget(message);
    setReplyQuote(null);
    setReplyQuoteComment(null);
    setReplyPick({});
    setQuoteCommentEdit(null);
    setExtraQuotes(NO_QUOTES);
  }, []);
  /**
   * Adds a selection to the quotes above the composer; the first one starts the reply. Returns
   * the quote's place in the row, or null when the pick was already there.
   * With an anchor, a quote that was added opens its comment pill there.
   */
  const addQuote = useCallback(
    (message: ThreadMessage, text: string, anchor?: QuoteAnchor): number | null => {
      const armed = armedReply.current;
      if (!armed.target || !armed.quote) {
        setReplyTarget(message);
        setReplyQuote(text);
        setReplyQuoteComment(null);
        setReplyPick({});
        setExtraQuotes(NO_QUOTES);
        if (anchor) setQuoteCommentEdit({ index: 0, anchor });
        return 0;
      }
      const stacked = [{ message: armed.target, text: armed.quote }, ...armed.extras];
      if (stacked.some((quote) => quote.message.id === message.id && quote.text === text)) {
        return null;
      }
      setExtraQuotes([...armed.extras, { message, text }]);
      if (anchor) setQuoteCommentEdit({ index: armed.extras.length + 1, anchor });
      return armed.extras.length + 1;
    },
    [],
  );
  /** Sets or clears the comment on a quote by its place in the row. */
  const setQuoteComment = useCallback((index: number, comment: string) => {
    const clean = cleanComment(comment);
    if (index === 0) {
      setReplyQuoteComment(clean || null);
      return;
    }
    const { extras } = armedReply.current;
    const edited = extras[index - 1];
    // The draft object is the quote's pick: an unchanged comment keeps it, so a send that
    // carried it still clears it.
    if (!edited || (edited.comment ?? "") === clean) return;
    setExtraQuotes(
      extras.map((quote, place) => {
        if (place !== index - 1) return quote;
        const { comment: _dropped, ...rest } = quote;
        return clean ? { ...rest, comment: clean } : rest;
      }),
    );
  }, []);
  /** Drops one quote by its place in the stack; dropping the first promotes the next. */
  const removeQuote = useCallback(
    (index: number) => {
      const { extras } = armedReply.current;
      setQuoteCommentEdit(null);
      if (index > 0) {
        setExtraQuotes(extras.filter((_, place) => place !== index - 1));
      } else if (extras[0]) {
        setReplyTarget(extras[0].message);
        setReplyQuote(extras[0].text);
        setReplyQuoteComment(extras[0].comment ?? null);
        setReplyPick(extras[0]);
        setExtraQuotes(extras.slice(1));
      } else {
        clearReply();
      }
    },
    [clearReply],
  );
  const runError = threadRunError(activeSnapshot, dismissedRunErrorIds);
  const displayedRunError = !sendError ? runError : null;
  const displayedRunErrorId = displayedRunError ? (activeSnapshot?.run?.id ?? null) : null;
  const runRetryable =
    Boolean(displayedRunErrorId) && canRetryRun(activeSnapshot?.run, bootstrapMe?.userId);
  const displayedRunErrorIdRef = useRef(displayedRunErrorId);
  displayedRunErrorIdRef.current = displayedRunErrorId;
  const isActiveTarget = (target: RetryTarget) =>
    target.groupId !== undefined
      ? activeGroupId.current === target.groupId
      : activeBotId.current === target.botId;
  const queries = useSpaceQueries();
  const retrySave = useSave({
    save: (target: RetryTarget, client) => client.threads.retry(target),
    stale: (target) => [
      queries.threads.get.queryKey({
        input: target.groupId !== undefined ? { groupId: target.groupId } : { botId: target.botId },
      }),
    ],
    onSaved: (_, target) => {
      // Hide the old failure while the live retry signal refreshes the thread.
      setDismissedRunErrorIds((current) => new Set(current).add(target.runId));
    },
    onFailed: (error, target) => {
      if (isActiveTarget(target) && displayedRunErrorIdRef.current === target.runId) {
        setSendError(errorText(error, t`Could not try again`));
      }
    },
  });
  const handleRunErrorPresented = useCallback((runId: string) => {
    rememberSeenRunErrorId(runId);
  }, []);

  function cancelFocusPrompt() {
    focusPromptAbortRef.current?.abort();
    focusPromptAbortRef.current = null;
    focusPromptBotIdRef.current = null;
  }

  /** Starts a new bot's onboarding, then offers its focus card unless the user engages first. */
  async function startFocusPrompt(botId: string, immediate: boolean) {
    // Register cancellation before awaiting start so leaving the bot during
    // startup cannot miss the abort and still schedule a late focus card.
    cancelFocusPrompt();
    const controller = new AbortController();
    focusPromptAbortRef.current = controller;
    focusPromptBotIdRef.current = botId;
    const started = await rpc.onboarding
      .start({ botId })
      .then(() => true)
      .catch(() => false);
    if (!started || controller.signal.aborted || focusPromptBotIdRef.current !== botId) {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
      return;
    }
    void scheduleFocusPrompt({
      immediate,
      signal: controller.signal,
      shouldSkip: () => sendingRef.current,
      prompt: async () => {
        if (focusPromptBotIdRef.current !== botId || activeBotId.current !== botId) return;
        await rpc.onboarding.promptFocus({ botId }).catch(() => undefined);
      },
    }).finally(() => {
      if (focusPromptAbortRef.current === controller) {
        focusPromptAbortRef.current = null;
        focusPromptBotIdRef.current = null;
      }
    });
  }

  useEffect(() => {
    if (focusPromptBotIdRef.current && focusPromptBotIdRef.current !== activeId) {
      cancelFocusPrompt();
    }
  }, [activeId]);

  useEffect(() => () => cancelFocusPrompt(), []);

  // Switching chats keeps other chats' pending attachments with their previews;
  // only the open chat's files are shown and sent (activePendingAttachments).
  useEffect(() => {
    clearReply();
    setAttachmentNotice(null);
    setSendError(null);
  }, [activeId, clearReply, groupId, inGroup]);

  const answerMessage = useCallback(
    async (
      message: ThreadMessage,
      text: string,
      fields?: LoginFieldInput[],
      dismiss?: boolean,
      remember?: false,
    ) => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return;
      clearReadBoundary();
      await rpc.threads.answer({
        ...(groupId ? { groupId } : { botId: botId! }),
        runId: message.runId ?? "",
        messageId: message.id,
        answer: text,
        ...(fields ? { fields } : {}),
        ...(remember === false ? { remember } : {}),
        ...(dismiss ? { dismiss: true as const } : {}),
      });
      // The answer is saved; live events can reconcile a failed refresh.
      try {
        if (groupId && activeGroupId.current === groupId) {
          await refreshGroupThreadRef.current(groupId);
        } else if (botId && activeBotId.current === botId) {
          await refreshThreadRef.current(botId);
        }
      } catch {}
    },
    [],
  );
  const reactToMessage = useCallback(
    async (message: ThreadMessage, reaction: MessageReaction) => {
      const botId = activeBotId.current;
      const groupId = activeGroupId.current;
      if (!botId && !groupId) return;
      try {
        const result = await rpc.threads.react({
          ...(groupId ? { groupId } : { botId: botId! }),
          messageId: message.id,
          reaction,
          clientNonce: newClientId(),
        });
        if (result.runIds?.length) {
          // The reaction is saved; a failed refresh is caught up by live events.
          try {
            if (groupId && activeGroupId.current === groupId) {
              await refreshGroupThreadRef.current(groupId);
            } else if (botId && activeBotId.current === botId) {
              await refreshThreadRef.current(botId);
            }
          } catch {}
        }
      } catch (error) {
        const stillHere = groupId
          ? activeGroupId.current === groupId
          : activeBotId.current === botId;
        if (!stillHere) return;
        setSendError(errorText(error, t`Could not update reaction`));
      }
    },
    [t],
  );
  const onAttachmentPick = useCallback(
    (files: FileList | readonly File[] | null) => {
      const threadKey = activeGroupId.current ?? activeBotId.current;
      if (!threadKey || !files?.length) return false;
      const ATTACHMENT_MAX_COUNT = attachmentMaxCount(bootstrapMe);
      const existing = attachmentsForThread(pendingAttachments, threadKey);
      const next: PendingAttachment[] = [];
      const skipped: string[] = [];
      for (const file of Array.from(files)) {
        if (existing.length + next.length >= ATTACHMENT_MAX_COUNT) {
          skipped.push(t`${file.name} (max ${ATTACHMENT_MAX_COUNT} attachments)`);
          continue;
        }
        // Raster photos get a chance to shrink before server-side size validation.
        if (file.size > attachmentMaxBytes(bootstrapMe) && !canPrepareImage(file)) {
          skipped.push(
            t`${file.name} (over ${attachmentSizeLabel(attachmentMaxBytes(bootstrapMe))})`,
          );
          continue;
        }
        const mimeType = inferAttachmentMimeType(file.name, file.type);
        if (!mimeType) {
          skipped.push(file.name);
          continue;
        }
        next.push({
          // A client id, not file metadata: two picks of equal metadata are separate attachments.
          id: newClientId(),
          threadKey,
          file,
          // Only types a browser shows inline get a preview; a HEIC photo would be a broken image.
          previewUrl: isAttachmentImageMimeType(mimeType) ? URL.createObjectURL(file) : undefined,
        });
      }
      if (next.length) setPendingAttachments((current) => [...current, ...next]);
      setAttachmentNotice(skipped.length ? t`Skipped ${skipped.join(", ")}` : null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return next.length > 0;
    },
    [pendingAttachments, bootstrapMe, t],
  );
  useEffect(() => {
    if (!pendingAttachments.length) uploadedSendArtifacts.current.clear();
  }, [pendingAttachments]);
  const removeAttachment = useCallback((attachment: PendingAttachment) => {
    revokePendingAttachmentPreviews([attachment]);
    setPendingAttachments((current) => current.filter((item) => item.id !== attachment.id));
  }, []);
  /** A deleted chat's files can never be sent: drop them and release their previews. */
  const discardThreadAttachments = useCallback((threadKey: string) => {
    setPendingAttachments((current) => {
      const discarded = attachmentsForThread(current, threadKey);
      if (!discarded.length) return current;
      revokePendingAttachmentPreviews(discarded);
      return current.filter((attachment) => !discarded.includes(attachment));
    });
  }, []);
  const sendMessage = useCallback(
    async (
      draft: string,
      mentions: ComposerMention[],
      clientNonce: string,
      imageHandling?: "file",
    ) => {
      const initialBotTarget = activeBotId.current;
      const initialGroupTarget = activeGroupId.current;
      if ((!initialBotTarget && !initialGroupTarget) || sending) return false;
      const selectionAtSend = chatSelection.current;
      const originStillOpen = () => chatSelection.current === selectionAtSend;
      const editsAtSend = draftEdits.current;
      // The reply this send carries, read from the ref so a callback that outlived
      // a re-pick of the same message still carries the armed one; a reply picked
      // after this point is for the next message.
      const armedAtSend = armedReply.current;
      const {
        target: replyAtSend,
        quote: replyQuoteAtSend,
        comment: replyQuoteCommentAtSend,
        extras: extraQuotesAtSend,
      } = armedAtSend;
      const originThreadKey = initialGroupTarget ?? initialBotTarget;
      const attachments = attachmentsForThread(pendingAttachments, originThreadKey);
      const plan = resolveComposerSendPlan({
        text: draft,
        mentions,
        hasAttachments: attachments.length > 0,
      });
      // Quotes with no words are a message of their own; routines and a group chip keep their paths.
      const cardsOnly =
        !plan.shouldSend &&
        !plan.shouldOpenGroup &&
        !plan.shouldRunRoutines &&
        Boolean(replyAtSend && replyQuoteAtSend);
      if (plan.isNoOp && !cardsOnly) return false;
      const sendsMessage = plan.shouldSend || cardsOnly;
      const reroutedToGroup = Boolean(
        plan.rerouteGroupId && plan.rerouteGroupId !== initialGroupTarget,
      );
      const groupTarget = plan.rerouteGroupId ?? initialGroupTarget;
      const botTarget = reroutedToGroup ? undefined : initialBotTarget;
      if (
        sendsMessage &&
        (groupTarget || botsRef.current.find((bot) => bot.id === botTarget)?.notifyOnFinish)
      ) {
        const permissionRequest = requestBrowserNotificationPermission();
        if (permissionRequest) void permissionRequest.then(flushPendingBrowserNotifications);
      }
      // The open page rides only on text this chat sends, never on a group or routine-only send.
      const fromPage =
        sendsMessage && !reroutedToGroup
          ? pageSession.send(plan.trimmed, activeSnapshot?.messages ?? [], replyAtSend?.id)
          : { text: plan.trimmed, replyToMessageId: undefined };
      const trimmed = fromPage.text.trim();
      const replyToMessageId = fromPage.replyToMessageId;
      // Only a message this chat sends, replying where the user chose, carries the armed
      // quotes; a routine-only send, a group reroute or the page's card carries none of them.
      const carriesArmedReply = sendsMessage && !reroutedToGroup && !replyToMessageId;
      sendingRef.current = true;
      setSending(true);
      setSendError(null);
      clearReadBoundary();
      setSentCount((count) => count + 1);
      // Plain text shows in the chat at once; the stored message replaces it when it arrives.
      if (
        sendsMessage &&
        !reroutedToGroup &&
        attachments.length === 0 &&
        trimmed &&
        messageTextFits(trimmed)
      ) {
        const send = {
          threadKey: originThreadKey!,
          clientNonce,
          text: trimmed,
          afterSeq: newestMessageSeq(activeSnapshot?.messages ?? []),
          replyToMessageId: replyToMessageId ?? replyAtSend?.id,
          replyQuote: replyToMessageId ? undefined : (replyQuoteAtSend ?? undefined),
          replyQuoteComment: replyToMessageId ? undefined : (replyQuoteCommentAtSend ?? undefined),
          extraReplyQuotes:
            !carriesArmedReply || !replyQuoteAtSend || !extraQuotesAtSend.length
              ? undefined
              : extraQuotesAtSend.map(({ message, text, comment }) => ({
                  messageId: message.id,
                  role: message.role,
                  ...(message.botId ? { botId: message.botId } : {}),
                  text,
                  ...(comment ? { comment } : {}),
                })),
        };
        setPendingSends((current) => [
          ...current.filter((pending) => pending.clientNonce !== clientNonce),
          send,
        ]);
      }
      // Without a seq the stored message cannot be told apart, so the refresh shows it instead.
      const settlePendingSend = (acceptedSeq?: number) =>
        setPendingSends((current) =>
          acceptedSeq === undefined
            ? current.filter((pending) => pending.clientNonce !== clientNonce)
            : current.map((pending) =>
                pending.clientNonce === clientNonce ? { ...pending, acceptedSeq } : pending,
              ),
        );
      const dropDelayedSetup = () => {
        // Only after successful engagement so a failed upload/send keeps the setup card.
        if (initialBotTarget && focusPromptBotIdRef.current === initialBotTarget) {
          cancelFocusPrompt();
        }
      };
      // Keep the draft cleared once the submission is confirmed accepted.
      let accepted = false;
      try {
        if (!sendsMessage) {
          if (plan.shouldRunRoutines) {
            await rpc.threads.sendWithRoutines({
              ...(groupTarget ? { groupId: groupTarget } : { botId: botTarget! }),
              clientNonce,
              routineIds: plan.routineIds,
            });
            accepted = true;
          }
          // No message went out, so the armed quotes stay for the one they were picked for.
          dropDelayedSetup();
          revokePendingAttachmentPreviews(attachments);
          setPendingAttachments((current) =>
            current.filter((attachment) => !attachments.includes(attachment)),
          );
          setAttachmentNotice(null);
          if (reroutedToGroup && groupTarget) {
            if (originStillOpen()) navigate(`/app/g/${groupTarget}`);
            return true;
          }
          // The routine is saved; live events reconcile a failed refresh.
          if (groupTarget && activeGroupId.current === groupTarget) {
            void refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
          } else if (botTarget && activeBotId.current === botTarget) {
            void refreshThreadRef.current(botTarget).catch(() => undefined);
          }
          return true;
        }
        if (!messageTextFits(trimmed)) {
          const limit = new Intl.NumberFormat(i18n.locale).format(THREAD_MESSAGE_TEXT_MAX_LENGTH);
          throw new Error(t`Messages can be up to ${limit} characters.`);
        }
        const artifactIds: string[] = [];
        const uploaded =
          uploadedSendArtifacts.current.get(clientNonce) ?? new WeakMap<File, string>();
        uploadedSendArtifacts.current.set(clientNonce, uploaded);
        for (const pending of attachments) {
          const existing = uploaded.get(pending.file);
          if (existing) {
            artifactIds.push(existing);
            continue;
          }
          const mimeType = inferAttachmentMimeType(pending.file.name, pending.file.type);
          if (!mimeType) {
            throw new Error(t`Unsupported file type: ${pending.file.name}`);
          }
          const file = await prepareImage(pending.file);
          const contentBase64 = await readFileAsBase64(file);
          // Stable per pending attachment, so a retry under a new send nonce
          // (an edited draft) gets back the artifact this upload already made.
          // Scoped to the target: a retry rerouted to a group uploads afresh
          // rather than replaying another chat's artifact.
          const uploadNonce = `attachment:${groupTarget ?? botTarget}:${pending.id}`;
          const artifact = await rpc.artifacts.create(
            groupTarget
              ? {
                  groupId: groupTarget,
                  name: pending.file.name,
                  mimeType,
                  contentBase64,
                  clientNonce: uploadNonce,
                }
              : {
                  botId: botTarget!,
                  name: pending.file.name,
                  mimeType,
                  contentBase64,
                  clientNonce: uploadNonce,
                },
          );
          uploaded.set(pending.file, artifact.id);
          artifactIds.push(artifact.id);
        }
        const payload = {
          ...(groupTarget ? { groupId: groupTarget } : { botId: botTarget! }),
          clientNonce,
          imageHandling: imageHandling ?? "confirm",
          text: trimmed || undefined,
          mentions: plan.mentionPayload.length ? plan.mentionPayload : undefined,
          artifactIds: artifactIds.length ? artifactIds : undefined,
          replyToMessageId: reroutedToGroup ? undefined : (replyToMessageId ?? replyAtSend?.id),
          replyQuote: carriesArmedReply ? (replyQuoteAtSend ?? undefined) : undefined,
          replyQuoteComment: carriesArmedReply ? (replyQuoteCommentAtSend ?? undefined) : undefined,
          extraReplyQuotes:
            !carriesArmedReply || !replyQuoteAtSend || !extraQuotesAtSend.length
              ? undefined
              : extraQuotesAtSend.map((quote) => ({
                  messageId: quote.message.id,
                  text: quote.text,
                  ...(quote.comment ? { comment: quote.comment } : {}),
                })),
          fromPage: !reroutedToGroup && replyToMessageId ? true : undefined,
        } as const;
        // The routines run in the same server operation as the message: both or neither.
        const sent = plan.shouldRunRoutines
          ? (await rpc.threads.sendWithRoutines({ ...payload, routineIds: plan.routineIds })).send
          : await rpc.threads.send(payload);
        accepted = true;
        settlePendingSend(sent?.seq);
        if (sent && botTarget && activeBotId.current === botTarget) {
          updateSnapshot((current) =>
            applyThreadSendReceipt(
              current,
              {
                botId: botTarget,
                runId: sent.runId,
                taskId: sent.taskId,
              },
              terminalRunReceipts.current,
            ),
          );
        }
        uploadedSendArtifacts.current.delete(clientNonce);
        dropDelayedSetup();
        // Clears only what the payload carried; a group reroute leaves the origin chat's quotes to
        // the chat switch that follows.
        if (carriesArmedReply) clearSentReply(armedAtSend);
        revokePendingAttachmentPreviews(attachments);
        // Keep files picked while this send was in flight.
        setPendingAttachments((current) =>
          current.filter((attachment) => !attachments.includes(attachment)),
        );
        // Refresh sidebar status even when a bot→group reroute navigates away below.
        void refreshBots().catch(() => undefined);
        if (reroutedToGroup && groupTarget) {
          if (originStillOpen()) navigate(`/app/g/${groupTarget}`);
          return true;
        }
        if (groupTarget && activeGroupId.current === groupTarget) setAttachmentNotice(null);
        if (botTarget && activeBotId.current === botTarget) setAttachmentNotice(null);
        if (groupTarget) void refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        else if (botTarget) void refreshThreadRef.current(botTarget).catch(() => undefined);
        return true;
      } catch (error) {
        settlePendingSend();
        const isConfirmation = isImageInputConfirmation(error);
        // Offer the file resend only for the unchanged draft this send carried.
        const confirmation = isConfirmation && draftEdits.current === editsAtSend;
        const failure = {
          message: errorText(error, t`Failed to send message`),
          imageConfirmation: confirmation,
        };
        if (reroutedToGroup && originStillOpen()) {
          setSendFailure(failure);
        } else if (groupTarget && activeGroupId.current === groupTarget) {
          setSendFailure(failure);
        } else if (botTarget && activeBotId.current === botTarget) {
          setSendFailure(failure);
        }
        return isConfirmation ? false : accepted;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [
      activeSnapshot?.messages,
      pageSession,
      clearSentReply,
      flushPendingBrowserNotifications,
      navigate,
      pendingAttachments,
      sending,
      t,
      i18n.locale,
    ],
  );
  const stopRun = useCallback(async () => {
    if (sending) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const botTarget = activeBotId.current;
      const groupTarget = activeGroupId.current;
      if (groupTarget) {
        setSendError(null);
        try {
          await rpc.threads.stop({ groupId: groupTarget });
        } catch (error) {
          if (activeGroupId.current === groupTarget) {
            setSendError(errorText(error, t`Failed to stop`));
          }
          return;
        }
        // Clear run UI ahead of the run.cancelled event so refresh races with in-flight gets.
        if (activeGroupId.current === groupTarget) {
          updateSnapshot((prev) =>
            prev && prev.groupId === groupTarget ? clearActiveThreadRuns(prev) : prev,
          );
        }
        await refreshGroupThreadRef.current(groupTarget).catch(() => undefined);
        return;
      }
      if (!botTarget) return;
      setSendError(null);
      try {
        await rpc.threads.stop({ botId: botTarget });
      } catch (error) {
        if (activeBotId.current === botTarget) {
          setSendError(errorText(error, t`Failed to stop`));
        }
        return;
      }
      // Clear local run/busy immediately rather than waiting for run.cancelled so a
      // superseded in-flight refresh (older cursor) cannot leave Stop enabled / Take control
      // blocked while the API is already idle.
      if (activeBotId.current === botTarget) {
        updateSnapshot((prev) =>
          !prev || (prev.botId !== botTarget && prev.botId) ? prev : clearActiveThreadRuns(prev),
        );
        const currentComputer = computerRef.current;
        if (currentComputer?.busyBotName) {
          commitComputer({ ...currentComputer, busyBotName: null });
        }
      }
      await refreshThreadRef.current(botTarget).catch(() => undefined);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [sending, t]);

  function dismissComposerError() {
    // The strip shows one message at a time, so only dismiss the run failure when it is the
    // one on screen; otherwise a live run would be silenced before it has even failed.
    const failedRunId = displayedRunErrorId;
    setSendError(null);
    if (failedRunId) {
      rememberSeenRunErrorId(failedRunId);
      setDismissedRunErrorIds((current) => new Set(current).add(failedRunId));
    }
  }

  function retryRun() {
    const runId = displayedRunErrorId;
    const botId = activeBotId.current;
    const groupId = activeGroupId.current;
    if (!runId || sendingRef.current) return;
    if (groupId) retrySave.run({ groupId, runId });
    else if (botId) retrySave.run({ botId, runId });
  }

  return {
    activePendingAttachments,
    attachmentNotice,
    fileInputRef,
    onAttachmentPick,
    removeAttachment,
    discardThreadAttachments,
    replyTarget: activeReplyTarget,
    replyQuote: activeReplyQuote,
    replyQuoteComment: activeReplyQuoteComment,
    replyPick,
    setReplyTarget,
    setReplyQuote,
    extraQuotes: activeExtraQuotes,
    addQuote,
    setQuoteComment,
    quoteCommentEdit,
    editQuoteComment,
    closeQuoteComment,
    removeQuote,
    replyToMessage,
    clearReply,
    sending,
    pendingSends,
    sentCount,
    /** Laid over the transcript's own props: scroll on send, and the sends not stored yet. */
    transcriptProps: {
      followRequest: sentCount,
      ...(pendingTranscript ? { transcript: pendingTranscript } : {}),
    },
    sendMessage,
    stopRun,
    answerMessage,
    reactToMessage,
    sendError,
    setSendError,
    imageConfirmation,
    clearImageConfirmation,
    dismissedRunErrorIds,
    displayedRunError,
    displayedRunErrorId,
    handleRunErrorPresented,
    dismissComposerError,
    retryRun: runRetryable && !retrySave.pending && !sending ? retryRun : undefined,
    startFocusPrompt,
  };
}
