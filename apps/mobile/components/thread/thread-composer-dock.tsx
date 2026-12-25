import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { replyAttachment } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useContext, useEffect, useRef, useState } from "react";
import type { AccessibilityActionEvent, LayoutRectangle, ScrollViewInstance } from "react-native";
import {
  I18nManager,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import type { SharedValue } from "react-native-reanimated";
import Animated, {
  interpolate,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { CallKeyboardContext } from "../../lib/calls/call-keyboard-context";
import { hapticImpact } from "../../lib/native/haptics";
import type { ThreadColumnPadding } from "../../lib/thread/scroll/thread-edges";
import { moveAttachment } from "../../lib/thread/send/move-attachment";
import type { PendingAttachment } from "../../lib/thread/send/thread-attachments";
import type { ArmedQuote } from "../../lib/thread/send/thread-send";
import { previewMessageText } from "../../lib/thread/thread-message-text";
import { ComposerReplyPreview } from "../composer/composer-reply-preview";
import { ReplyDismissButton } from "../composer/reply-dismiss-button";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";
import { QuoteSheet } from "./quote-sheet";
import { ThreadEdgeFade } from "./thread-edge-fade";

/**
 * Holds the composer above the keyboard, with the reply being written and the draft's
 * attachments over it.
 */
export function ThreadComposerDock({
  hidden,
  keyboardProgress,
  columnPadding,
  topInset,
  notice,
  onHeight,
  replyTarget,
  authorOf,
  replyQuotes,
  onRemoveQuote,
  onCommentQuote,
  threadTarget,
  onDismissReply,
  attachmentNotice,
  attachments,
  onRemoveAttachment,
  onMoveAttachment,
  selectionBar,
  children,
}: {
  hidden: boolean;
  /** Frame by frame, including a swipe that drags the keyboard down. */
  keyboardProgress: SharedValue<number>;
  columnPadding: ThreadColumnPadding;
  /** Room the floating header takes; the dock grows no further up. */
  topInset: number;
  /** Shown above the reply, as part of the dock. */
  notice: ReactNode;
  /** The space the list must keep clear: the dock at rest, not following the keyboard. */
  onHeight: (height: number) => void;
  replyTarget: MobileMessage | null;
  authorOf: (message: MobileMessage) => string;
  /** The passages the reply quotes; none for a reply to the whole message. */
  replyQuotes: readonly ArmedQuote[];
  onRemoveQuote: (index: number) => void;
  onCommentQuote: (index: number, comment: string) => void;
  threadTarget?: MobileArtifactTarget;
  onDismissReply: () => void;
  attachmentNotice: string | null;
  attachments: readonly PendingAttachment[];
  onRemoveAttachment: (id: string) => void;
  onMoveAttachment: (id: string, targetId: string) => void;
  /** Takes the composer's place while messages are being chosen; the composer stays mounted. */
  selectionBar?: ReactNode;
  children: ReactNode;
}) {
  const tokens = mobileTokens();
  const { t } = useLingui();
  const [editing, setEditing] = useState<ArmedQuote | null>(null);
  const quoteList = useRef<ScrollViewInstance>(null);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const rootOwnsBottom = useContext(CallKeyboardContext);
  // An iPhone window that runs the screen's full height, status bar to home indicator, rests the
  // input on the safe area as system apps do. Other iOS windows (landscape, iPad, one pane of a
  // dual-screen phone) keep it just above the indicator.
  const fullHeightPhone = Platform.OS === "ios" && !Platform.isPad && insets.top > 0;
  const composerRestingPadding = rootOwnsBottom
    ? 12
    : fullHeightPhone
      ? insets.bottom
      : Platform.OS === "ios"
        ? Math.max(insets.bottom - 14, 8)
        : Math.max(insets.bottom + 12, 24);
  // Hands the composer from the keyboard to the safe area as the keyboard moves, so it never
  // dips into the home indicator and then jumps back up.
  const composerKeyboardPadding = useAnimatedStyle(() => ({
    paddingBottom: interpolate(keyboardProgress.value, [0, 1], [composerRestingPadding, 12]),
  }));

  // Ends about halfway up the input, following it as the keyboard moves.
  const fadeHeight = useAnimatedStyle(() => ({
    height: interpolate(keyboardProgress.value, [0, 1], [composerRestingPadding, 12]) + 22,
  }));

  // A read-only chat has no composer, but its messages can still be chosen and copied.
  const controlsShown = !hidden || Boolean(selectionBar);
  const noticeHeight = useRef(0);
  const controlsHeight = useRef(0);
  const report = () =>
    onHeight(
      noticeHeight.current + (controlsShown ? controlsHeight.current + composerRestingPadding : 0),
    );
  useEffect(report, [composerRestingPadding, controlsShown, onHeight]);

  return (
    // Floats over the messages, which scroll underneath it; only its controls take touches.
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        { top: topInset, justifyContent: "flex-end" },
        columnPadding,
      ]}
    >
      {controlsShown ? <ThreadEdgeFade edge="bottom" style={fadeHeight} /> : null}
      <View
        pointerEvents="box-none"
        onLayout={(event) => {
          noticeHeight.current = event.nativeEvent.layout.height;
          report();
        }}
      >
        {notice}
      </View>
      <Animated.View
        pointerEvents="box-none"
        style={[
          { display: controlsShown ? "flex" : "none", flexShrink: 1 },
          composerKeyboardPadding,
        ]}
      >
        <View
          pointerEvents="box-none"
          style={{ flexShrink: 1 }}
          onLayout={(event) => {
            controlsHeight.current = event.nativeEvent.layout.height;
            report();
          }}
        >
          {selectionBar}
          <View
            pointerEvents="box-none"
            style={{
              display: selectionBar || hidden ? "none" : "flex",
              flexShrink: 1,
              // What does not fit goes up, so Send stays above the keyboard.
              justifyContent: "flex-end",
            }}
          >
            {replyQuotes.length ? (
              <ScrollView
                ref={quoteList}
                style={{ maxHeight: height * 0.3, flexGrow: 0 }}
                keyboardShouldPersistTaps="handled"
                onContentSizeChange={() => quoteList.current?.scrollToEnd({ animated: false })}
              >
                {replyQuotes.map((quote, index) => (
                  <ReplySurface key={`${quote.message.id}:${quote.text}`}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t`Edit citation: ${quote.text}`}
                      onPress={() => setEditing(quote)}
                      style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}
                    >
                      <NativeSymbol
                        ios="quote.opening"
                        android="chatbox-outline"
                        size={16}
                        color={tokens.mutedForeground}
                      />
                      <Text
                        numberOfLines={1}
                        style={{ flex: 1, color: tokens.foreground, ...typeScale.footnote }}
                      >
                        {quote.comment?.trim() || quote.text}
                      </Text>
                      <NativeSymbol
                        ios="pencil"
                        android="pencil"
                        size={16}
                        color={tokens.mutedForeground}
                      />
                    </Pressable>
                    <ReplyDismissButton onPress={() => onRemoveQuote(index)} />
                    {editing === quote ? (
                      <QuoteSheet
                        message={quote.message}
                        editing={quote}
                        quotes={replyQuotes}
                        onCancel={() => setEditing(null)}
                        onQuote={(_, comment) => {
                          onCommentQuote(index, comment);
                          setEditing(null);
                        }}
                      />
                    ) : null}
                  </ReplySurface>
                ))}
              </ScrollView>
            ) : replyTarget ? (
              <ReplySurface>
                <ComposerReplyPreview
                  author={authorOf(replyTarget)}
                  text={previewMessageText(replyTarget)}
                  attachment={replyAttachment(replyTarget.blocks)}
                  threadTarget={threadTarget}
                />
                <ReplyDismissButton onPress={onDismissReply} />
              </ReplySurface>
            ) : null}
            {attachmentNotice ? (
              <Text style={{ color: tokens.warning, marginTop: 12, fontSize: 13 }}>
                {attachmentNotice}
              </Text>
            ) : null}
            {attachments.length ? (
              <AttachmentRow
                attachments={attachments}
                onMove={onMoveAttachment}
                onRemove={onRemoveAttachment}
              />
            ) : null}
            {children}
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

type Drag = {
  id: string;
  /** The file whose place the dragged one takes. */
  targetId: string;
  /** Where the files were when the drag began; the ones that make room must not move the target. */
  places: Array<LayoutRectangle & { id: string }>;
  /** The files it began with. Adding or removing one ends the drag. */
  ids: string;
};

/**
 * The draft's files. After a hold, a copy of the file follows the finger while the others make room
 * around its own, hidden one. The list itself changes once, at the drop.
 */
function AttachmentRow({
  attachments,
  onMove,
  onRemove,
}: {
  attachments: readonly PendingAttachment[];
  onMove: (id: string, targetId: string) => void;
  onRemove: (id: string) => void;
}) {
  const finger = useSharedValue({ x: 0, y: 0 });
  const frames = useRef(new Map<string, LayoutRectangle>());
  const rowWidth = useRef(0);
  const ids = attachments.map(({ id }) => id).join();
  // The gesture can report again before the last change has rendered, so it reads the ref.
  const latest = useRef<Drag | null>(null);
  const [shown, setShown] = useState<Drag | null>(null);
  const drag = shown?.ids === ids ? shown : null;
  function show(next: Drag | null) {
    latest.current = next;
    setShown(next);
  }
  function start(x: number, y: number) {
    const places = attachments.flatMap(({ id }) => {
      const frame = frames.current.get(id);
      return frame ? [{ ...frame, id }] : [];
    });
    const held = places.find(
      (place) =>
        x >= place.x && x <= place.x + place.width && y >= place.y && y <= place.y + place.height,
    );
    if (!held) return;
    hapticImpact();
    show({ id: held.id, targetId: held.id, places, ids });
  }
  /** Aims at the place whose centre is nearest to the dragged file's. */
  function move(x: number, y: number) {
    const current = latest.current;
    const from = current?.places.find(({ id }) => id === current.id);
    if (!current || !from) return;
    const distance = (place: LayoutRectangle) =>
      Math.hypot(
        place.x + place.width / 2 - (from.x + from.width / 2 + x),
        place.y + place.height / 2 - (from.y + from.height / 2 + y),
      );
    const [nearest] = current.places.toSorted((a, b) => distance(a) - distance(b));
    if (nearest && nearest.id !== current.targetId) show({ ...current, targetId: nearest.id });
  }
  function end(dropped: boolean, x: number, y: number) {
    move(x, y);
    const last = latest.current;
    show(null);
    if (dropped && last?.ids === ids && last.targetId !== last.id) onMove(last.id, last.targetId);
  }
  const pan = Gesture.Pan()
    .enabled(attachments.length > 1)
    .activateAfterLongPress(500)
    .onStart((event) => {
      finger.value = { x: 0, y: 0 };
      scheduleOnRN(start, event.x, event.y);
    })
    .onUpdate((event) => {
      finger.value = { x: event.translationX, y: event.translationY };
      scheduleOnRN(move, event.translationX, event.translationY);
    })
    .onEnd((event, success) => {
      scheduleOnRN(end, success, event.translationX, event.translationY);
    });
  const following = useAnimatedStyle(() => ({
    transform: [{ translateX: finger.value.x }, { translateY: finger.value.y }],
  }));
  const files = drag ? moveAttachment(attachments, drag.id, drag.targetId) : attachments;
  const dragged = files.find(({ id }) => id === drag?.id);
  const from = drag?.places.find(({ id }) => id === drag.id);
  return (
    <GestureDetector gesture={pan}>
      <View
        onLayout={(event) => {
          rowWidth.current = event.nativeEvent.layout.width;
        }}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          marginTop: 12,
        }}
      >
        {files.map((attachment, index) => (
          <Animated.View
            key={attachment.id}
            layout={LinearTransition}
            onLayout={(event) => frames.current.set(attachment.id, event.nativeEvent.layout)}
            style={{ opacity: attachment === dragged ? 0 : 1 }}
          >
            <PendingAttachmentChip
              attachment={attachment}
              neighbours={[files[index - 1]?.id, files[index + 1]?.id]}
              onMove={(targetId) => onMove(attachment.id, targetId)}
              onRemove={() => onRemove(attachment.id)}
            />
          </Animated.View>
        ))}
        {dragged && from ? (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              {
                position: "absolute",
                top: from.y,
                start: I18nManager.isRTL ? rowWidth.current - from.x - from.width : from.x,
                opacity: 0.8,
              },
              following,
            ]}
          >
            <PendingAttachmentChip
              attachment={dragged}
              neighbours={[undefined, undefined]}
              onMove={() => {}}
              onRemove={() => {}}
            />
          </Animated.View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

function PendingAttachmentChip({
  attachment,
  neighbours: [previousId, nextId],
  onMove,
  onRemove,
}: {
  attachment: PendingAttachment;
  neighbours: [previousId: string | undefined, nextId: string | undefined];
  onMove: (targetId: string) => void;
  onRemove: () => void;
}) {
  const tokens = mobileTokens();
  const { t } = useLingui();
  // On the Remove button, since making the whole chip one element would hide that button.
  const reorderActions = {
    accessibilityActions: [
      ...(previousId ? [{ name: previousId, label: t`Move earlier` }] : []),
      ...(nextId ? [{ name: nextId, label: t`Move later` }] : []),
    ],
    onAccessibilityAction: (event: AccessibilityActionEvent) =>
      onMove(event.nativeEvent.actionName),
  };
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const previewUri = attachment.previewUri;

  if (previewUri && failedUri !== previewUri) {
    return (
      <View style={{ paddingTop: 6, paddingEnd: 6 }}>
        <Image
          source={{ uri: previewUri }}
          onError={() => setFailedUri(previewUri)}
          style={{
            width: 56,
            height: 56,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: tokens.border,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Remove ${ph({ name: attachment.name })}`}
          {...reorderActions}
          hitSlop={8}
          onPress={onRemove}
          style={{
            position: "absolute",
            top: 0,
            end: 0,
            width: 22,
            height: 22,
            borderRadius: 11,
            borderWidth: 1,
            borderColor: tokens.border,
            backgroundColor: tokens.card,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <NativeSymbol ios="xmark" android="close" size={11} color={tokens.mutedForeground} />
        </Pressable>
      </View>
    );
  }

  const isImage = attachment.mimeType.startsWith("image/");

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tokens.border,
        backgroundColor: tokens.card,
        paddingHorizontal: 12,
        paddingVertical: 8,
      }}
    >
      <NativeSymbol
        ios={isImage ? "photo" : "paperclip"}
        android={isImage ? "image-outline" : "attach"}
        size={16}
        color={tokens.mutedForeground}
      />
      <Text style={{ color: tokens.foreground, maxWidth: 140 }} numberOfLines={1}>
        {isImage ? t`Image` : attachment.name}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Remove ${ph({ name: attachment.name })}`}
        {...reorderActions}
        onPress={onRemove}
      >
        <NativeSymbol ios="xmark" android="close" size={14} color={tokens.mutedForeground} />
      </Pressable>
    </View>
  );
}

/** The glass row the reply, or each quote, sits in above the composer. */
function ReplySurface({ children }: { children: ReactNode }) {
  const tokens = mobileTokens();
  return (
    <GlassSurface
      style={{
        marginTop: 12,
        borderRadius: 999,
        paddingStart: 16,
        paddingEnd: 10,
        paddingVertical: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      }}
      fallbackStyle={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: tokens.glassStroke,
        backgroundColor: tokens.glassFill,
        paddingStart: 12,
        paddingEnd: 12,
        paddingVertical: 10,
      }}
    >
      {children}
    </GlassSurface>
  );
}
