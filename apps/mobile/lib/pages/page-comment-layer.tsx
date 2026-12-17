import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { CommentAnswer, PageComments } from "@rakazo/chat-ui/page-comments";
import type { PageCommentDraft } from "@rakazo/contracts";
import { PAGE_COMMENT_NOTE_MAX_LENGTH } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { useMobileTokens } from "../native/native";

const SEND_ICON = { ios: "arrow.up", android: "arrow-up" } as const;
// A reply longer than this is clamped to three lines with "More".
const LONG_REPLY = 150;

/**
 * What the owner sees over the page in comment mode that the page's own frame does not draw (it
 * draws the outlines, the numbered badges and the skeleton bars itself, in the page's accent): the
 * one-line input bar docked above the keyboard for the block just tapped, and above the page's
 * bottom the count pill with its round send, what needs a decision, and the bot's answers.
 */
export function PageCommentLayer({ commenting }: { commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { on, pick, applied } = commenting;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <KeyboardAvoidingView
        pointerEvents="box-none"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.bottom}
      >
        {applied !== null ? (
          <Text
            accessibilityRole="alert"
            style={[styles.updated, { color: tokens.mutedForeground }]}
          >
            {applied > 0
              ? t`${plural(applied, { one: "Updated # spot", other: "Updated # spots" })}`
              : t`Page updated`}
          </Text>
        ) : null}
        {commenting.answers.map((answer) => (
          <AnswerCard key={answer.comment.id} answer={answer} commenting={commenting} />
        ))}
        {on && pick ? <NoteBar commenting={commenting} /> : <QueueBar commenting={commenting} />}
      </KeyboardAvoidingView>
    </View>
  );
}

/** One pill: the line to type, and a round button that sends this and everything queued. */
function NoteBar({ commenting }: { commenting: PageComments }) {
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
    <View style={[styles.bar, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      <TextInput
        autoFocus
        accessibilityLabel={t`Your comment`}
        placeholder={full ? t`This page is full. Send its comments first.` : t`Add a comment…`}
        placeholderTextColor={tokens.faintForeground}
        editable={!full}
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
        accessibilityLabel={editing ? t`Delete comment` : t`Cancel`}
        icon={
          editing ? { ios: "trash", android: "trash-outline" } : { ios: "xmark", android: "close" }
        }
        prominence="quiet"
        size="compact"
        onPress={() => (editing ? commenting.remove(editing) : commenting.cancelPick())}
      />
      <NativeActionButton
        accessibilityLabel={t`Send comments`}
        icon={SEND_ICON}
        size="compact"
        fill={false}
        disabled={!ready || full || commenting.sending.length > 0}
        onPress={() => commenting.addAndSend(note)}
      />
    </View>
  );
}

/** The bot's short answer, neutral, with the choice to make the change after all. */
function AnswerCard({ answer, commenting }: { answer: CommentAnswer; commenting: PageComments }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [more, setMore] = useState(false);
  const long = answer.reply.length > LONG_REPLY;
  return (
    <View style={[styles.sheet, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      <Text numberOfLines={1} style={[styles.quote, { color: tokens.mutedForeground }]}>
        {answer.comment.note}
      </Text>
      <Text
        numberOfLines={more ? undefined : 3}
        style={[styles.reply, { color: tokens.popoverForeground }]}
      >
        {answer.reply}
      </Text>
      <View style={styles.row}>
        {long && !more ? (
          <NativeActionButton
            label={t`More`}
            prominence="plain"
            size="compact"
            fill={false}
            onPress={() => setMore(true)}
          />
        ) : null}
        <NativeActionButton
          label={t`Dismiss`}
          prominence="secondary"
          size="compact"
          fill={false}
          onPress={() => commenting.dismiss(answer)}
        />
        <NativeActionButton
          label={t`Make the change`}
          size="compact"
          fill={false}
          disabled={commenting.sending.length > 0}
          onPress={() => commenting.makeChange(answer)}
        />
      </View>
    </View>
  );
}

/** A comment that needs a decision: its spot was removed, or the bot could not change it. */
function NeedsYou({
  comment,
  commenting,
}: {
  comment: PageCommentDraft;
  commenting: PageComments;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const gone = commenting.removed(comment);
  const problem = commenting.problemOf(comment.id);
  if (!gone && !problem) return null;
  return (
    <View style={styles.need}>
      <Text style={[styles.reason, { color: tokens.popoverForeground }]}>
        {gone ? t`Its spot was removed. Send it for the whole page?` : problem?.reason}
      </Text>
      <View style={styles.row}>
        {gone ? (
          <NativeActionButton
            label={t`Discard`}
            prominence="secondary"
            size="compact"
            fill={false}
            onPress={() => commenting.remove(comment.id)}
          />
        ) : null}
        <NativeActionButton
          label={gone ? t`Send for page` : t`Try again`}
          size="compact"
          fill={false}
          disabled={commenting.sending.length > 0}
          onPress={() => (gone ? commenting.sendForPage(comment.id) : commenting.retry(comment.id))}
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
  const count = comments.length;
  return (
    <View style={[styles.sheet, { backgroundColor: tokens.popover, borderColor: tokens.border }]}>
      {working
        ? null
        : comments.map((comment) => (
            <NeedsYou key={comment.id} comment={comment} commenting={commenting} />
          ))}
      <View style={styles.row}>
        <View style={[styles.pill, { backgroundColor: tokens.primary }]}>
          {working ? <ActivityIndicator color={tokens.primaryForeground} /> : null}
          <Text style={[styles.pillText, { color: tokens.primaryForeground }]}>
            {working
              ? t`Changing the page…`
              : t`${plural(count, { one: "# comment", other: "# comments" })}`}
          </Text>
        </View>
        <NativeActionButton
          accessibilityLabel={t`${plural(count, { one: "Send # comment", other: "Send # comments" })}`}
          icon={SEND_ICON}
          size="compact"
          fill={false}
          busy={working}
          onPress={() => commenting.send()}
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
  updated: { ...typeScale.caption, textAlign: "center" },
  quote: { ...typeScale.footnote },
  reply: { ...typeScale.secondary },
  need: { gap: 6 },
  reason: { ...typeScale.caption },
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
