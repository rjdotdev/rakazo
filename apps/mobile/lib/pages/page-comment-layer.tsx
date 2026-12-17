import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { PageComments } from "@rakazo/chat-ui/page-comments";
import type { PageRect } from "@rakazo/contracts";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { withAlpha } from "../appearance/ripple";
import { useMobileTokens } from "../native/native";

const MARKER = 26;

const boxStyle = ({ x, y, width, height }: PageRect) => ({
  left: x,
  top: y,
  width,
  height,
});

/**
 * What the owner sees over the page in comment mode, in the frame's own pixels: a marker on each
 * queued block, a pulse over each block the bot is working on, the note field for the block just
 * picked, and below it the queue with its send. Touches reach the page except on these controls.
 */
export function PageCommentLayer({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { on, comments, rects, pick, sending, applied } = commenting;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {comments.map((comment, index) => {
        const rect = rects[comment.id];
        if (!rect || (!on && !sending.includes(comment.id))) return null;
        return sending.includes(comment.id) ? (
          <Working key={comment.id} rect={rect} label={t`Changing this part of the page`} />
        ) : (
          <View key={comment.id} pointerEvents="box-none" style={[styles.fill]}>
            <View
              pointerEvents="none"
              style={[
                styles.box,
                boxStyle(rect),
                {
                  borderColor: withAlpha(tokens.primary, 0.5),
                  backgroundColor: withAlpha(tokens.primary, 0.06),
                },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t`Comment ${index + 1}: ${comment.note}`}
              hitSlop={10}
              onPress={() => commenting.edit(comment.id)}
              style={[
                styles.marker,
                {
                  backgroundColor: tokens.primary,
                  left: Math.max(2, rect.x + rect.width - MARKER / 2),
                  top: Math.max(2, rect.y - MARKER / 2),
                },
              ]}
            >
              <Text style={[styles.markerText, { color: tokens.primaryForeground }]}>
                {index + 1}
              </Text>
            </Pressable>
          </View>
        );
      })}
      {on && pick ? (
        <View
          pointerEvents="none"
          style={[
            styles.box,
            boxStyle(pick.rect),
            {
              borderColor: tokens.primary,
              borderWidth: 2,
              backgroundColor: withAlpha(tokens.primary, 0.1),
            },
          ]}
        />
      ) : null}
      <KeyboardAvoidingView
        pointerEvents="box-none"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.bottom}
      >
        {applied !== null ? (
          <View pointerEvents="none" style={styles.toastRow}>
            <View
              style={[
                styles.toast,
                { backgroundColor: tokens.popover, borderColor: tokens.border },
              ]}
            >
              <Text style={[styles.toastTitle, { color: tokens.popoverForeground }]}>
                {t`Changed the page`}
              </Text>
              {applied ? (
                <Text
                  numberOfLines={1}
                  style={[styles.toastText, { color: tokens.mutedForeground }]}
                >
                  {applied}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}
        {on && pick ? <NoteSheet commenting={commenting} /> : <QueueBar commenting={commenting} />}
      </KeyboardAvoidingView>
    </View>
  );
}

/** A soft pulse over the block, so what it says stays readable while the bot works on it. */
function Working({ rect, label }: { rect: PageRect; label: string }) {
  const tokens = useMobileTokens();
  const pulse = useRef(new Animated.Value(0.06)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.2, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.06, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={[
        styles.box,
        boxStyle(rect),
        { borderColor: tokens.primary, backgroundColor: tokens.primary, opacity: pulse },
      ]}
    />
  );
}

function NoteSheet({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { pick } = commenting;
  const editing = pick?.editing;
  const [note, setNote] = useState(
    () => commenting.comments.find((comment) => comment.id === editing)?.note ?? "",
  );
  if (!pick) return null;
  const ready = note.trim().length > 0;
  const full = commenting.full && !editing;
  return (
    <View style={[styles.sheet, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      {pick.label || pick.anchor.quote ? (
        <Text numberOfLines={1} style={[styles.quote, { color: tokens.mutedForeground }]}>
          {pick.anchor.quote ?? pick.label}
        </Text>
      ) : null}
      <TextInput
        autoFocus
        multiline
        accessibilityLabel={t`Your comment`}
        placeholder={t`What should change here?`}
        placeholderTextColor={tokens.faintForeground}
        value={note}
        maxLength={PAGE_COMMENT_NOTE_MAX_LENGTH}
        onChangeText={setNote}
        style={[styles.input, { color: tokens.popoverForeground, borderColor: tokens.border }]}
      />
      {full ? (
        <Text accessibilityRole="alert" style={[styles.reason, { color: tokens.destructive }]}>
          {t`This page has as many comments as it can hold. Send them first.`}
        </Text>
      ) : null}
      <View style={styles.row}>
        <NativeActionButton
          label={t`Cancel`}
          prominence="secondary"
          size="compact"
          onPress={commenting.cancelPick}
        />
        {editing ? (
          <NativeActionButton
            label={t`Delete`}
            prominence="destructive"
            size="compact"
            fill={false}
            onPress={() => commenting.remove(editing)}
          />
        ) : (
          <NativeActionButton
            label={t`Change now`}
            prominence="secondary"
            size="compact"
            disabled={!ready || commenting.sending.length > 0}
            onPress={() => commenting.applyNow(note)}
          />
        )}
        <NativeActionButton
          label={editing ? t`Save` : t`Add`}
          size="compact"
          fill={false}
          disabled={!ready || full}
          onPress={() => commenting.add(note)}
        />
      </View>
    </View>
  );
}

function QueueBar({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { comments, sending } = commenting;
  if (!comments.length) return null;
  const working = sending.length > 0;
  const problem = comments.map((comment) => commenting.problemOf(comment.id)).find(Boolean);
  const count = comments.length;
  return (
    <View style={[styles.sheet, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      {problem && !working ? (
        <Text accessibilityRole="alert" style={[styles.reason, { color: tokens.destructive }]}>
          {problem.reason}
        </Text>
      ) : null}
      <View style={styles.row}>
        <View style={styles.count}>
          {working ? <ActivityIndicator color={tokens.mutedForeground} /> : null}
          <Text style={[styles.countText, { color: tokens.popoverForeground }]}>
            {working
              ? t`Changing the page…`
              : t`${plural(count, { one: "# comment", other: "# comments" })}`}
          </Text>
        </View>
        <NativeActionButton
          label={t`${plural(count, { one: "Send # comment", other: "Send # comments" })}`}
          size="compact"
          fill={false}
          busy={working}
          onPress={commenting.send}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: StyleSheet.absoluteFill,
  box: { position: "absolute", borderWidth: 1, borderRadius: 12 },
  marker: {
    position: "absolute",
    width: MARKER,
    height: MARKER,
    borderRadius: MARKER / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  markerText: { ...typeScale.footnote, fontWeight: "600" },
  toastRow: { alignItems: "center" },
  toast: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    maxWidth: "100%",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  toastTitle: { ...typeScale.caption, fontWeight: "500", flexShrink: 0 },
  toastText: { ...typeScale.caption, flexShrink: 1 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 12, gap: 8 },
  sheet: {
    gap: 10,
    padding: 12,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  quote: { ...typeScale.footnote },
  input: {
    ...typeScale.body,
    minHeight: 44,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: "top",
  },
  reason: { ...typeScale.caption },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  count: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  countText: { ...typeScale.secondary, fontWeight: "500" },
});
