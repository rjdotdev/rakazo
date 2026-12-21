import { useLingui } from "@lingui/react/macro";
import { useApprovalStackState } from "@rakazo/chat-ui/hooks";

import {
  answerableAskMessageIds,
  continuedSenderMessageIds,
  dismissableAskMessageIds,
  groupTranscriptApprovalStacks,
  groupVoiceChats,
  memberName,
  messageAuthorName,
  otherAuthor,
  separateAskAnswers,
  timeSeparatorIds,
  unreadDividerMessageId,
  voiceChatHoldsMessage,
} from "@rakazo/core";
import { Fragment, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { ListRenderItemInfo } from "react-native";
import { StyleSheet, View } from "react-native";
import type { MobileBot, MobileMessage, MobileSnapshot } from "../../lib/api/mobile-types";
import { callClock } from "../../lib/calls/call-session";
import { useUiLocale } from "../../lib/i18n/i18n";
import type { UserBubble } from "../../lib/messages/user-bubble";
import { threadHeaderFloats } from "../../lib/thread/scroll/thread-edges";
import { previewMessageText } from "../../lib/thread/thread-message-text";
import type { useThreadTranscript } from "../../lib/thread/thread-transcript";
import { VoiceChatCard } from "../calls/VoiceChatCard";
import { ApprovalStackHeader } from "./approval-stack";
import { hasSenderLabelContent } from "./message-bubble";
import type { MessageRowActions } from "./message-row";
import { MessageRow } from "./message-row";
import type { MobileTranscriptItem } from "./thread-message-list";
import { threadItemKey } from "./thread-message-list";
import { TimeSeparator } from "./time-separator";
import { UnreadDivider } from "./unread-divider";

const rowStyles = StyleSheet.create({
  row: { marginTop: 12, width: "100%" },
});

function retainSet<T>(previous: ReadonlySet<T>, next: Set<T>): ReadonlySet<T> {
  if (previous.size !== next.size) return next;
  for (const item of next) {
    if (!previous.has(item)) return next;
  }
  return previous;
}

function sameMessages(previous: readonly MobileMessage[], next: readonly MobileMessage[]): boolean {
  return (
    previous.length === next.length && previous.every((message, index) => message === next[index])
  );
}

function retainThreadItem(
  previous: MobileTranscriptItem<MobileMessage> | undefined,
  next: MobileTranscriptItem<MobileMessage>,
): MobileTranscriptItem<MobileMessage> {
  if (!previous || previous.kind !== next.kind) return next;
  if (previous.kind === "message" && next.kind === "message") {
    return previous.message === next.message ? previous : next;
  }
  if (previous.kind === "voiceChat" && next.kind === "voiceChat") {
    return previous.key === next.key && sameMessages(previous.messages, next.messages)
      ? previous
      : next;
  }
  if (previous.kind === "approvalStackHeader" && next.kind === "approvalStackHeader") {
    return previous.key === next.key && sameMessages(previous.group.messages, next.group.messages)
      ? previous
      : next;
  }
  return next;
}

/** Stable row actions that call the latest screen actions, so settled rows don't re-render. */
export function useLatestRowActions(current: MessageRowActions): MessageRowActions {
  const rowActionsRef = useRef(current);
  useLayoutEffect(() => {
    rowActionsRef.current = current;
  });
  return useMemo<MessageRowActions>(
    () => ({
      helperToggle: (measure, toggle, opening) =>
        rowActionsRef.current.helperToggle(measure, toggle, opening),
      reply: (message) => rowActionsRef.current.reply(message),
      quote: (message) => rowActionsRef.current.quote(message),
      select: (text) => rowActionsRef.current.select(text),
      startSelection: (message) => rowActionsRef.current.startSelection(message),
      toggleSelection: (message) => rowActionsRef.current.toggleSelection(message),
      speak: (message) => rowActionsRef.current.speak(message),
      react: (message, reaction) => rowActionsRef.current.react(message, reaction),
      markUnread: (message) => rowActionsRef.current.markUnread(message),
      setPin: (pin) => rowActionsRef.current.setPin(pin),
      sharePage: (id, hasChart) => rowActionsRef.current.sharePage(id, hasChart),
      skipImage: (input) => rowActionsRef.current.skipImage(input),
      answer: (message, answer, fields, dismiss, remember) =>
        rowActionsRef.current.answer(message, answer, fields, dismiss, remember),
      openBot: (id, name) => rowActionsRef.current.openBot(id, name),
      openComputer: (id, name) => rowActionsRef.current.openComputer(id, name),
      previewFile: (artifactId) => rowActionsRef.current.previewFile(artifactId),
      previewImage: (target, gallery, messageId) =>
        rowActionsRef.current.previewImage(target, gallery, messageId),
      jump: (id) => rowActionsRef.current.jump(id),
      dismissChoice: (id, question) => rowActionsRef.current.dismissChoice(id, question),
      openPeerChat: (peer) => rowActionsRef.current.openPeerChat(peer),
      layout: (id, y, index) => rowActionsRef.current.layout(id, y, index),
    }),
    [],
  );
}

/** Renders the chat's message rows and voice call cards for the live list and pinned pages. */
export function useThreadRows({
  receipts,
  snap,
  userId,
  transcript,
  rowActions,
  pinnedIds,
  botId,
  groupId,
  inGroup,
  readOnly,
  onCall,
  displayName,
  mentionBots,
  currentBot,
  currentBotStatus,
  userBubble,
  columnWidth,
  readSeq,
  markedUnreadMessageId,
  highlightedMessageId,
  selectedIds,
}: {
  receipts?: ReadonlyMap<string, React.ReactNode[]>;
  snap: MobileSnapshot | null;
  userId: string;
  transcript: ReturnType<typeof useThreadTranscript>;
  rowActions: MessageRowActions;
  pinnedIds?: ReadonlySet<string>;
  botId?: string;
  groupId?: string;
  inGroup: boolean;
  readOnly: boolean;
  onCall: boolean;
  displayName?: string;
  mentionBots: MobileBot[];
  currentBot?: MobileBot;
  currentBotStatus?: string;
  userBubble?: UserBubble;
  columnWidth: number;
  /** What the user had read up to when this visit began. */
  readSeq: number | null;
  markedUnreadMessageId?: string;
  highlightedMessageId: string | null;
  /** The messages chosen to copy together; null while not choosing. */
  selectedIds: ReadonlySet<string> | null;
}) {
  const { t } = useLingui();
  const locale = useUiLocale();
  const { showBotSenderName, reactionView, exchanges, visibleMessages } = transcript;
  const separateAnswers = useMemo(() => separateAskAnswers(visibleMessages), [visibleMessages]);
  const prevAnswerableAskIds = useRef<ReadonlySet<string>>(new Set());
  const answerableAskIds = useMemo(() => {
    const next = retainSet(prevAnswerableAskIds.current, answerableAskMessageIds(snap, userId));
    prevAnswerableAskIds.current = next;
    return next;
  }, [snap, userId]);
  const prevDismissableAskIds = useRef<ReadonlySet<string>>(new Set());
  const dismissableAskIds = useMemo(() => {
    const next = retainSet(prevDismissableAskIds.current, dismissableAskMessageIds(snap, userId));
    prevDismissableAskIds.current = next;
    return next;
  }, [snap, userId]);
  const prevSeparatorIds = useRef<ReadonlySet<string>>(new Set());
  const separatorIds = useMemo(() => {
    const next = retainSet(prevSeparatorIds.current, timeSeparatorIds(visibleMessages));
    prevSeparatorIds.current = next;
    return next;
  }, [visibleMessages]);
  const unreadDividerId = useMemo(
    () => unreadDividerMessageId(visibleMessages, readSeq, snap?.olderCursor ?? null, userId),
    [visibleMessages, readSeq, snap?.olderCursor, userId],
  );
  const stackState = useApprovalStackState();
  const prevItemsRef = useRef<Map<string, MobileTranscriptItem<MobileMessage>>>(new Map());
  const prevContinuedSenderIds = useRef<ReadonlySet<string>>(new Set());
  // Group calls and approval stacks in reading order, flatten stacks so each card keeps its own
  // FlatList key across group transitions, then reverse for the inverted list.
  const { liveItems, stackGroups, continuedSenderIds } = useMemo(() => {
    const breakBeforeIds = new Set(separatorIds);
    if (unreadDividerId) breakBeforeIds.add(unreadDividerId);
    const rawEntries = groupTranscriptApprovalStacks(
      groupVoiceChats(visibleMessages),
      breakBeforeIds,
    );
    const stackGroups = rawEntries.filter((entry) => entry.kind === "approvalStack");
    const flatItems: MobileTranscriptItem<MobileMessage>[] = [];
    for (const entry of rawEntries) {
      if (entry.kind === "approvalStack") {
        flatItems.push({ kind: "approvalStackHeader", key: entry.key, group: entry });
        for (const message of entry.messages) flatItems.push({ kind: "message", message });
      } else {
        flatItems.push(entry);
      }
    }
    const nextMap = new Map<string, MobileTranscriptItem<MobileMessage>>();
    const retainedItems = flatItems.map((item) => {
      const key = threadItemKey(item);
      const retained = retainThreadItem(prevItemsRef.current.get(key), item);
      nextMap.set(key, retained);
      return retained;
    });
    prevItemsRef.current = nextMap;
    const nextContinued = retainSet(
      prevContinuedSenderIds.current,
      continuedSenderMessageIds(
        rawEntries.map((entry) =>
          entry.kind === "approvalStack"
            ? { kind: "message" as const, message: entry.messages[0]! }
            : entry,
        ),
        separatorIds,
        unreadDividerId,
        hasSenderLabelContent,
      ),
    );
    prevContinuedSenderIds.current = nextContinued;
    return {
      liveItems: retainedItems.reverse(),
      stackGroups,
      continuedSenderIds: nextContinued,
    };
  }, [visibleMessages, separatorIds, unreadDividerId]);
  const stackMetaByMessageId = useMemo(() => {
    const map = new Map<string, { hidden: boolean; peek: 0 | 1 | 2; topGap: number }>();
    for (const group of stackGroups) {
      const view = stackState.viewFor(group.messages);
      const peekCount: 1 | 2 = group.messages.length >= 3 ? 2 : 1;
      for (let i = 0; i < group.messages.length; i++) {
        const message = group.messages[i]!;
        const isActive = i === view.activeIndex;
        map.set(message.id, {
          hidden: !view.expanded && !isActive,
          peek: !view.expanded && isActive ? peekCount : 0,
          topGap: view.expanded && i > 0 ? 8 : 6,
        });
      }
    }
    return map;
  }, [stackGroups, stackState.viewFor]);
  const messagesById = useMemo(
    () => new Map((snap?.messages ?? []).map((message) => [message.id, message])),
    [snap?.messages],
  );

  const renderMessageRow = useCallback(
    (
      message: MobileMessage,
      options?: {
        enableJump?: boolean;
        index?: number;
        stackMeta?: { hidden: boolean; peek: 0 | 1 | 2; topGap: number };
      },
    ) => {
      const parent = message.replyToMessageId
        ? messagesById.get(message.replyToMessageId)
        : undefined;
      const replyAuthor = messageAuthorName(
        {
          role: message.replyPreview?.role ?? parent?.role,
          botId: message.replyPreview?.botId ?? parent?.botId,
          author: message.replyPreview?.author ?? parent?.author,
        },
        userId,
        (replyBotId) =>
          memberName(snap?.members, replyBotId) ??
          mentionBots.find((bot) => bot.id === replyBotId)?.name ??
          displayName,
        { you: t`You`, bot: t`Bot` },
      );
      const messageReactions = reactionView.reactions.get(message.id);
      const activityBotId =
        !inGroup && message.role === "bot" && message.id.startsWith("progress:")
          ? (message.botId ?? botId)
          : undefined;
      const activityBot = activityBotId
        ? (snap?.members?.find((member) => member.botId === activityBotId) ??
          (currentBot?.id === activityBotId ? currentBot : undefined))
        : undefined;
      const activityStatus = activityBotId
        ? (snap?.activeRuns?.find((run) => run.botId === activityBotId)?.status ??
          (snap?.run?.botId === activityBotId ? snap.run.status : currentBotStatus))
        : undefined;
      const row = (
        <MessageRow
          key={message.id}
          message={message}
          separateAnswers={separateAnswers.get(message.id)}
          actions={rowActions}
          botId={botId}
          bubbleBotId={botId ?? snap?.members?.[0]?.botId ?? ""}
          groupId={groupId}
          botName={displayName}
          hideSenderLabel={!options?.enableJump && continuedSenderIds.has(message.id)}
          showBotSenderName={showBotSenderName}
          bots={mentionBots}
          members={snap?.members}
          readOnly={readOnly}
          canSkipImage={Boolean(userId && message.author?.id === userId)}
          onCall={onCall}
          canAnswer={!readOnly && answerableAskIds.has(message.id)}
          canDismiss={dismissableAskIds.has(message.id)}
          highlighted={highlightedMessageId === message.id}
          separator={!options?.stackMeta && separatorIds.has(message.id)}
          headerAdjacent={
            !options?.stackMeta && threadHeaderFloats() && message.id === visibleMessages[0]?.id
          }
          unreadDivider={!options?.stackMeta && message.id === unreadDividerId}
          stackHidden={options?.stackMeta?.hidden}
          stackPeek={options?.stackMeta?.peek}
          stackTopGap={options?.stackMeta?.topGap}
          markedUnread={message.id === markedUnreadMessageId}
          pinned={pinnedIds?.has(message.id)}
          authorName={
            message.role === "user" ? otherAuthor(message.author, userId)?.name : undefined
          }
          replyAuthor={replyAuthor}
          replyFallbackText={parent ? previewMessageText(parent) : undefined}
          waitingForUser={[...(snap?.activeRuns ?? []), ...(snap?.run ? [snap.run] : [])].some(
            (run) =>
              run.id === message.runId &&
              (run.status === "waiting_input" || run.status === "waiting_takeover"),
          )}
          messageReactions={messageReactions}
          mentions={reactionView.mentions.get(message.id)}
          peerExchange={exchanges.lines.get(message.id)}
          activityBotId={activityBotId}
          activityColor={activityBot?.color}
          activityAvatarSet={activityBot?.avatarSet}
          activityStatus={activityStatus}
          userBubble={userBubble}
          inGroup={inGroup}
          columnWidth={columnWidth}
          enableJump={options?.enableJump ?? false}
          index={options?.index ?? 0}
          selecting={selectedIds !== null}
          selected={selectedIds?.has(message.id) ?? false}
        />
      );
      const links = receipts?.get(message.id);
      if (!links) return row;
      // Pinned rows measure their offset relative to the scroll content.
      if (options?.enableJump)
        return (
          <Fragment key={message.id}>
            {row}
            {links}
          </Fragment>
        );
      // Only the inverted list needs a wrapper to keep links below the message.
      const hidden = options?.stackMeta?.hidden;
      return (
        <View
          key={message.id}
          collapsable={false}
          accessibilityElementsHidden={hidden || undefined}
          importantForAccessibility={hidden ? "no-hide-descendants" : undefined}
          style={hidden ? { display: "none" } : undefined}
        >
          {row}
          {links}
        </View>
      );
    },
    [
      receipts,
      messagesById,
      separateAnswers,
      continuedSenderIds,
      showBotSenderName,
      snap?.members,
      snap?.activeRuns,
      snap?.run,
      mentionBots,
      displayName,
      reactionView.reactions,
      reactionView.mentions,
      exchanges.lines,
      inGroup,
      botId,
      groupId,
      currentBot,
      currentBotStatus,
      userBubble,
      rowActions,
      readOnly,
      onCall,
      answerableAskIds,
      dismissableAskIds,
      highlightedMessageId,
      selectedIds,
      separatorIds,
      visibleMessages[0]?.id,
      unreadDividerId,
      markedUnreadMessageId,
      pinnedIds,
      columnWidth,
      userId,
      t,
      locale,
    ],
  );

  const firstVisibleMessageId = visibleMessages[0]?.id;
  const renderEntry = ({ item }: ListRenderItemInfo<MobileTranscriptItem<MobileMessage>>) => {
    if (item.kind === "voiceChat") {
      return (
        <View
          style={[
            rowStyles.row,
            threadHeaderFloats() && item.messages[0]?.id === firstVisibleMessageId
              ? { marginTop: 0 }
              : undefined,
          ]}
        >
          {item.messages[0] && separatorIds.has(item.messages[0].id) ? (
            <TimeSeparator createdAt={item.messages[0].createdAt} />
          ) : null}
          {voiceChatHoldsMessage(item, unreadDividerId) ? (
            <UnreadDivider
              afterSeparator={Boolean(item.messages[0] && separatorIds.has(item.messages[0].id))}
            />
          ) : null}
          <VoiceChatCard
            callClock={callClock}
            group={item}
            selectedIds={selectedIds}
            onToggleSelection={rowActions.toggleSelection}
            onStartSelection={rowActions.startSelection}
          />
        </View>
      );
    }
    if (item.kind === "approvalStackHeader") {
      const first = item.group.messages[0]!;
      const view = stackState.viewFor(item.group.messages);
      return (
        <View
          style={[
            rowStyles.row,
            threadHeaderFloats() && first.id === firstVisibleMessageId
              ? { marginTop: 0 }
              : undefined,
          ]}
        >
          {separatorIds.has(first.id) ? <TimeSeparator createdAt={first.createdAt} /> : null}
          {first.id === unreadDividerId ? (
            <UnreadDivider afterSeparator={separatorIds.has(first.id)} />
          ) : null}
          <ApprovalStackHeader
            group={item.group}
            view={view}
            onSelect={(messageId) => stackState.select(item.group.messages, messageId)}
            onToggleExpanded={() => stackState.toggleExpanded(item.group.messages)}
          />
        </View>
      );
    }
    return renderMessageRow(item.message, { stackMeta: stackMetaByMessageId.get(item.message.id) });
  };
  const renderItemImplRef = useRef(renderEntry);
  renderItemImplRef.current = renderEntry;

  const renderItem = useCallback(
    (info: ListRenderItemInfo<MobileTranscriptItem<MobileMessage>>) =>
      renderItemImplRef.current(info),
    [],
  );

  // Only cross-row inputs that affect already-settled rows invalidate FlatList cells.
  const listExtraData = useMemo(
    () => ({
      receipts,
      continuedSenderIds,
      showBotSenderName,
      members: snap?.members,
      activeRuns: snap?.activeRuns,
      runStatus: snap?.run?.status,
      mentionBots,
      displayName,
      reactions: reactionView.reactions,
      mentions: reactionView.mentions,
      exchangeLines: exchanges.lines,
      inGroup,
      botId,
      groupId,
      currentBot,
      currentBotStatus,
      userBubble,
      rowActions,
      readOnly,
      onCall,
      answerableAskIds,
      dismissableAskIds,
      highlightedMessageId,
      selectedIds,
      separatorIds,
      firstVisibleMessageId,
      unreadDividerId,
      markedUnreadMessageId,
      pinnedIds,
      columnWidth,
      userId,
      locale,
      stackMetaByMessageId,
    }),
    [
      receipts,
      continuedSenderIds,
      showBotSenderName,
      snap?.members,
      snap?.activeRuns,
      snap?.run?.status,
      mentionBots,
      displayName,
      reactionView.reactions,
      reactionView.mentions,
      exchanges.lines,
      inGroup,
      botId,
      groupId,
      currentBot,
      currentBotStatus,
      userBubble,
      rowActions,
      readOnly,
      onCall,
      answerableAskIds,
      dismissableAskIds,
      highlightedMessageId,
      selectedIds,
      separatorIds,
      firstVisibleMessageId,
      unreadDividerId,
      markedUnreadMessageId,
      pinnedIds,
      columnWidth,
      userId,
      locale,
      stackMetaByMessageId,
    ],
  );

  return { liveItems, renderMessageRow, renderItem, listExtraData };
}
