import { i18n } from "@lingui/core";
import type {
  BotAvatarSet,
  ComputerReleaseReason,
  LoginFieldInput,
  MessageBlock,
  MessageReaction,
  ThreadMessage,
} from "@rakazo/contracts";
import type { ChildBotBlock, PeerExchange, TranscriptEntry } from "@rakazo/core";
import { isPeerReceiptBlocks, voiceChatHoldsMessage } from "@rakazo/core";
import { Reply } from "lucide-react";
import type { ReactNode } from "react";
import { Fragment } from "react";
import { LazyVoiceChatCard } from "../../../components/call/LazyVoiceChatCard";
import { ApprovalStack } from "../../../components/messages/ApprovalStack";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import type { PageBlock } from "../../../lib/pages/page-cards";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import type { ImportSetupTarget } from "../bots/import-setup-card";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import { FALLBACK_BOT_COLOR } from "./chat-shared";
import { MessageReactionChips } from "./message-reaction-chips";
import { MessageView } from "./message-view";
import type { useReplySwipe } from "./use-reply-swipe";

type BubbleWidth = (role: ThreadMessage["role"]) => string;

export function TranscriptRow({
  item,
  artifactTarget,
  separateAnswers,
  meId,
  markedUnreadMessageId,
  mentions,
  pages,
  isPageSuperseded,
  answerableAskIds,
  dismissableAskIds,
  exchanges,
  continuedSenderIds,
  separatorIds,
  unreadDividerId,
  reactions,
  messageById,
  sideChats,
  scrollRequestMessageId,
  onReveal,
  onCallBack,
  onOpenBot,
  onOpenPeerMessages,
  onAnswer,
  memberName,
  peerBot,
  jumpToMessage,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  voiceReady,
  speakingMessageId,
  callHoldsSpeaker,
  onSpeak,
  onOpenComputer,
  onReleaseComputer,
  onOpenImportSetup,
  onOpenAgentImport,
  onOpenApprovalSettings,
  rpc,
  showToolActivity,
  onReply,
  onMarkUnread,
  onReact,
  replySwipe,
  bubbleFrameWidth,
}: {
  item: TranscriptEntry<ThreadMessage>;
  artifactTarget: ArtifactTarget;
  separateAnswers: ReadonlyMap<string, ReadonlySet<MessageBlock>>;
  meId?: string;
  markedUnreadMessageId?: string;
  mentions: ReadonlyMap<string, readonly ChildBotBlock[]>;
  pages: ReadonlyMap<string, readonly PageBlock[]>;
  isPageSuperseded: (messageId: string, block: PageBlock) => boolean;
  answerableAskIds: Set<string>;
  dismissableAskIds: Set<string>;
  exchanges: ReadonlyMap<string, PeerExchange>;
  continuedSenderIds: ReadonlySet<string>;
  separatorIds: ReadonlySet<string>;
  unreadDividerId: string | null;
  reactions: ReadonlyMap<string, ReadonlyMap<MessageReaction, number>>;
  messageById: ReadonlyMap<string, ThreadMessage>;
  sideChats?: ReadonlyMap<string, ReactNode>;
  scrollRequestMessageId?: string;
  onReveal: () => void;
  onCallBack?: () => void;
  onOpenBot: (botId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  onAnswer: (
    message: ThreadMessage,
    text: string,
    fields?: LoginFieldInput[],
    dismiss?: boolean,
    remember?: false,
  ) => Promise<void>;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (
    botId: string,
  ) => { name?: string; color: string; status?: string; avatarSet?: BotAvatarSet } | undefined;
  jumpToMessage: (messageId: string) => void;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onAddRoutine: (name: string, prompt: string) => void;
  voiceReady: boolean;
  speakingMessageId?: string | null;
  callHoldsSpeaker: boolean;
  onSpeak: (message: ThreadMessage) => void;
  onOpenComputer: (botId?: string, takeControl?: boolean) => void;
  onReleaseComputer: (
    botId: string,
    runId: string | undefined,
    reason: ComputerReleaseReason,
  ) => Promise<void>;
  onOpenImportSetup?: (target: ImportSetupTarget) => void;
  onOpenAgentImport?: () => void;
  onOpenApprovalSettings?: () => void;
  rpc: ReturnType<typeof createSpaceRpc>;
  showToolActivity: boolean;
  onReply: (message: ThreadMessage) => void;
  onMarkUnread?: (message: ThreadMessage) => void;
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<void>;
  replySwipe: ReturnType<typeof useReplySwipe>;
  bubbleFrameWidth: BubbleWidth;
}) {
  if (item.kind === "voiceChat") {
    return (
      <div>
        {item.messages[0] && separatorIds.has(item.messages[0].id) ? (
          <TimeSeparator createdAt={item.messages[0].createdAt} locale={i18n.locale || "en"} />
        ) : null}
        {voiceChatHoldsMessage(item, unreadDividerId) ? (
          <UnreadDivider
            afterSeparator={Boolean(item.messages[0] && separatorIds.has(item.messages[0].id))}
          />
        ) : null}
        <LazyVoiceChatCard
          group={item}
          revealMessageId={scrollRequestMessageId}
          onReveal={onReveal}
          onCallBack={onCallBack}
        />
      </div>
    );
  }
  const renderMessageView = (
    message: ThreadMessage,
    peerReceipt: boolean,
    hideSenderLabel: boolean,
  ) => (
    <MessageView
      artifactTarget={artifactTarget}
      message={message}
      separateAnswers={separateAnswers.get(message.id)}
      meId={meId}
      markedUnread={message.id === markedUnreadMessageId}
      mentions={mentions.get(message.id)}
      pages={pages.get(message.id)}
      isPageSuperseded={isPageSuperseded}
      canAnswer={answerableAskIds.has(message.id)}
      canDismiss={dismissableAskIds.has(message.id)}
      onOpenBot={onOpenBot}
      onOpenPeerMessages={onOpenPeerMessages}
      peerExchange={exchanges.get(message.id)}
      hideSenderLabel={hideSenderLabel}
      onAnswer={onAnswer}
      speakerName={
        peerReceipt ? undefined : message.role === "bot" ? memberName?.(message.botId) : undefined
      }
      memberName={memberName}
      peerBot={peerBot}
      replyParent={message.replyToMessageId ? messageById.get(message.replyToMessageId) : undefined}
      onJumpToMessage={jumpToMessage}
      onRefresh={onRefresh}
      onBotChanged={onBotChanged}
      onAddRoutine={onAddRoutine}
      voiceReady={voiceReady}
      speaking={speakingMessageId === message.id}
      callHoldsSpeaker={callHoldsSpeaker}
      onSpeak={onSpeak}
      onOpenComputer={onOpenComputer}
      onReleaseComputer={onReleaseComputer}
      onOpenImportSetup={onOpenImportSetup}
      onOpenAgentImport={onOpenAgentImport}
      onOpenApprovalSettings={onOpenApprovalSettings}
      rpc={rpc}
      showToolActivity={showToolActivity}
      onReply={onReply}
      onMarkUnread={onMarkUnread}
      onReact={onReact}
    />
  );
  if (item.kind === "approvalStack") {
    const first = item.messages[0]!;
    const name = continuedSenderIds.has(first.id) ? undefined : memberName?.(first.botId);
    const bot = first.botId ? peerBot(first.botId) : undefined;
    return (
      <Fragment>
        {separatorIds.has(first.id) ? (
          <TimeSeparator createdAt={first.createdAt} locale={i18n.locale || "en"} />
        ) : null}
        {voiceChatHoldsMessage(item, unreadDividerId) ? (
          <UnreadDivider afterSeparator={separatorIds.has(first.id)} />
        ) : null}
        <div className="flex justify-start">
          <div className="relative w-full min-w-0 max-w-[min(calc(100%_-_8rem),36rem)] [@media(hover:none)]:max-w-xl">
            <ApprovalStack
              group={item}
              speaker={
                name
                  ? {
                      name,
                      botId: first.botId,
                      color: bot?.color ?? FALLBACK_BOT_COLOR,
                      avatarSet: bot?.avatarSet,
                    }
                  : undefined
              }
              revealMessageId={scrollRequestMessageId}
              onReveal={onReveal}
              renderMessage={(message) => (
                <div className="group/message relative hover:z-[1]">
                  {renderMessageView(message, false, true)}
                  {sideChats?.get(message.id)}
                  <MessageReactionChips reactions={reactions.get(message.id)} align="start" />
                </div>
              )}
            />
          </div>
        </div>
      </Fragment>
    );
  }
  const message = item.message;
  const peerReceipt = isPeerReceiptBlocks(message.blocks);
  const swipe = peerReceipt ? undefined : replySwipe(message);
  const messageReactions = reactions.get(message.id);
  return (
    <Fragment>
      {separatorIds.has(message.id) ? (
        <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} />
      ) : null}
      {message.id === unreadDividerId ? (
        <UnreadDivider afterSeparator={separatorIds.has(message.id)} />
      ) : null}
      <div
        data-message-id={message.id}
        className={peerReceipt ? "relative" : "group/message relative hover:z-[1]"}
      >
        <div
          className={
            peerReceipt
              ? undefined
              : `relative flex ${message.role === "user" ? "justify-end" : "justify-start"}`
          }
        >
          <div
            {...swipe}
            data-testid={peerReceipt ? undefined : "message-bubble-frame"}
            className={
              peerReceipt
                ? undefined
                : message.blocks.some(
                      (block) =>
                        block.kind === "ask" ||
                        block.kind === "mcp_approval" ||
                        block.kind === "tool_question",
                    )
                  ? "relative w-full min-w-0 max-w-[min(calc(100%_-_8rem),36rem)] [@media(hover:none)]:max-w-xl"
                  : message.blocks.some((block) => block.kind === "products")
                    ? "relative w-full min-w-0 max-w-[calc(100%_-_8rem)] [@media(hover:none)]:max-w-none"
                    : `relative ${
                        message.blocks.some(
                          (block) =>
                            block.kind === "app_connect" ||
                            block.kind === "page" ||
                            block.kind === "computer" ||
                            block.kind === "phone_call" ||
                            block.kind === "routine_event",
                        ) || pages.has(message.id)
                          ? "w-full"
                          : "w-fit"
                      } min-w-0 ${bubbleFrameWidth(message.role)}`
            }
          >
            {swipe ? (
              <Reply
                aria-hidden
                size={18}
                className="pointer-events-none absolute -left-8 top-2.5 hidden text-muted-foreground [[data-reply-ready]>&]:block"
              />
            ) : null}
            {renderMessageView(message, peerReceipt, continuedSenderIds.has(message.id))}
          </div>
        </div>
        {sideChats?.get(message.id)}
        {!peerReceipt ? (
          <MessageReactionChips
            reactions={messageReactions}
            align={message.role === "user" ? "end" : "start"}
          />
        ) : null}
      </div>
    </Fragment>
  );
}
