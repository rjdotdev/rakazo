import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { PageComments } from "@rakazo/chat-ui/page-comments";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { useMobileTokens } from "../native/native";

const SEND_ICON = { ios: "arrow.up", android: "arrow-up" } as const;

/**
 * What the owner sees over the page in comment mode that the page's own frame does not draw (it
 * draws the outlines, the numbered badges and the skeleton bars itself, in the page's accent): the
 * one-line input bar docked above the keyboard for the block just tapped, and above the page's
 * bottom the count pill with its round send.
 */
export function PageCommentLayer({ commenting }: { commenting: PageComments }) {
  const { on, pick } = commenting;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <KeyboardAvoidingView
        pointerEvents="box-none"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.bottom}
      >
        {on && pick ? <NoteBar commenting={commenting} /> : <QueueBar commenting={commenting} />}
      </KeyboardAvoidingView>
    </View>
  );
}

/** One pill: the line to type, and a round button that queues the note. */
function NoteBar({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { pick } = commenting;
  const [note, setNote] = useState("");
  if (!pick) return null;
  const ready = note.trim().length > 0;
  const { full } = commenting;
  return (
    <View style={[styles.bar, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      <TextInput
        autoFocus
        accessibilityLabel={t`Your comment`}
        placeholder={t`Add a comment…`}
        placeholderTextColor={tokens.faintForeground}
        returnKeyType="done"
        value={note}
        maxLength={PAGE_COMMENT_NOTE_MAX_LENGTH}
        onChangeText={setNote}
        onSubmitEditing={() => {
          if (ready && !full) commenting.add(note);
        }}
        style={[styles.field, { color: tokens.popoverForeground }]}
      />
      <NativeActionButton
        accessibilityLabel={t`Cancel`}
        icon={{ ios: "xmark", android: "close" }}
        prominence="quiet"
        size="compact"
        onPress={commenting.cancelPick}
      />
      <NativeActionButton
        accessibilityLabel={t`Add a comment`}
        icon={SEND_ICON}
        size="compact"
        fill={false}
        disabled={!ready || full}
        onPress={() => commenting.add(note)}
      />
    </View>
  );
}

/** The count of queued comments that wait, and the round button that sends them all. */
function QueueBar({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { comments, sending } = commenting;
  // Comments being worked on are not counted: their blocks show the work.
  const count = comments.filter((comment) => !sending.includes(comment.id)).length;
  if (!count) return null;
  return (
    <View style={[styles.sheet, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      <View style={styles.row}>
        <View style={[styles.pill, { backgroundColor: tokens.primary }]}>
          <Text style={[styles.pillText, { color: tokens.primaryForeground }]}>
            {t`${plural(count, { one: "# comment", other: "# comments" })}`}
          </Text>
        </View>
        <NativeActionButton
          accessibilityLabel={t`${plural(count, { one: "Send # comment", other: "Send # comments" })}`}
          icon={SEND_ICON}
          size="compact"
          fill={false}
          disabled={sending.length > 0}
          onPress={() => void commenting.send()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 12, gap: 8 },
  sheet: {
    gap: 10,
    padding: 12,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  field: { ...typeScale.body, flex: 1, minHeight: 36, paddingVertical: 0 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 10 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginRight: "auto",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  pillText: { ...typeScale.secondary, fontWeight: "600" },
});
