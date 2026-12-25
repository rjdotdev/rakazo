import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import {
  outgoingDraftExtras,
  outgoingDraftPresentation,
  outgoingDraftSubmission,
} from "@rakazo/contracts";
import { formatFileSize } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { useMobileTokens } from "../../lib/native/native";
import { openExternalUrl } from "../../lib/platform/open-url";
import { useSave } from "../../lib/query/query";
import { useThreadReadOnly } from "../../lib/thread/thread-read-only";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { ThreadCard, ThreadCardActions } from "./ThreadCard";

export function OutgoingDraftCard({
  block,
  messageId,
  runId,
  target,
  canAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  messageId: string;
  runId?: string | null;
  target: MobileArtifactTarget;
  canAnswer: boolean;
}) {
  const draft = block.outgoingDraft!;
  const { i18n, t } = useLingui();
  const tokens = useMobileTokens();
  const readOnly = useThreadReadOnly();
  const [values, setValues] = useState(draft.values);
  const [extras, setExtras] = useState(() => outgoingDraftExtras(draft));
  const answer = useSave({
    save: (input: { runId: string; answer: string }, send) =>
      send("threads/answer", { ...target, messageId, ...input }),
  });
  const { status, shown, isEmail, isPost, isReply } = outgoingDraftPresentation(
    block,
    draft.values,
    values,
    canAnswer && Boolean(runId) && !readOnly,
    !answer.pending && !answer.error ? answer.input?.answer : undefined,
  );
  const open = status === "pending";
  const { bcc } = block.status === "answered" ? outgoingDraftExtras(draft) : extras;
  const submission = outgoingDraftSubmission(draft, values, extras);
  const bccInvalid = !outgoingDraftSubmission(draft, draft.values, extras);
  const toLabel = t`To`;
  const caption = [typeScale.caption, { color: tokens.mutedForeground }];
  const body = [typeScale.body, { color: tokens.foreground }];
  const subjectStyle = [typeScale.headline, { color: tokens.foreground }];
  const editable = Boolean(open && !answer.pending);
  const replyLink = isPost ? draft.replyLink : undefined;

  return (
    <ThreadCard surface="fill" gap={10}>
      <View style={styles.header}>
        <NativeSymbol
          ios={isEmail ? "envelope" : isPost ? "globe" : "bubble.left"}
          android={isEmail ? "mail-outline" : isPost ? "globe-outline" : "chatbubble-outline"}
          size={15}
          color={tokens.mutedForeground}
        />
        <Text style={[caption, styles.headerLabel]}>
          {isReply || draft.replySubject !== undefined
            ? t`${draft.source} reply`
            : t`${draft.source} draft`}
        </Text>
        {replyLink ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => void openExternalUrl(replyLink)}
            hitSlop={8}
            style={({ pressed }) => [styles.replyLink, pressed && styles.pressed]}
          >
            <Text style={caption}>{t`View post`}</Text>
            <NativeSymbol
              ios="arrow.up.right"
              android="open-outline"
              size={12}
              color={tokens.mutedForeground}
            />
          </Pressable>
        ) : null}
      </View>
      {open && block.detail ? (
        <Text
          style={[styles.warning, { borderStartColor: tokens.warning, color: tokens.foreground }]}
        >
          {block.detail}
        </Text>
      ) : null}
      {draft.replySubject === undefined ? null : (
        <Text style={caption}>
          {draft.replySubject
            ? t`In the conversation “${draft.replySubject}”`
            : t`In an existing conversation`}
        </Text>
      )}
      {shown.kind === "email" ? (
        open && values.kind === "email" ? (
          <TextInput
            accessibilityLabel={t`Subject`}
            placeholder={t`Subject`}
            placeholderTextColor={tokens.mutedForeground}
            value={values.subject}
            onChangeText={(subject) => setValues({ ...values, subject })}
            style={[styles.input, ...subjectStyle]}
            editable={editable}
          />
        ) : shown.subject ? (
          <Text style={subjectStyle}>{shown.subject}</Text>
        ) : null
      ) : null}
      {shown.kind === "post" || values.kind === "post" ? null : (
        <AddressRow
          label={toLabel}
          open={open}
          editable={editable}
          isEmail={isEmail}
          value={open ? values.to : shown.to}
          onChange={(to) => setValues({ ...values, to })}
        />
      )}
      {bcc || (open && draft.bcc) ? (
        <AddressRow
          label={t`Bcc`}
          open={open}
          editable={editable}
          isEmail
          value={bcc}
          invalid={bccInvalid}
          onChange={(bcc) => setExtras({ ...extras, bcc })}
        />
      ) : null}
      {open ? (
        <TextInput
          accessibilityLabel={t`Message`}
          placeholder={t`Message`}
          placeholderTextColor={tokens.mutedForeground}
          value={values.body}
          onChangeText={(body) => setValues({ ...values, body })}
          style={[styles.input, isPost ? styles.postMessage : styles.emailMessage, ...body]}
          editable={editable}
          multiline
        />
      ) : (
        <Text style={body}>{shown.body}</Text>
      )}
      {extras.signature && (open || status === "inactive") ? (
        <View style={styles.signature}>
          <Text style={[caption, styles.signatureLabel]}>
            {t`Your Gmail signature will be added`}
          </Text>
          {open ? (
            <NativeActionButton
              label={t`Remove signature`}
              prominence="quiet"
              size="compact"
              fill={false}
              disabled={!editable}
              onPress={() => setExtras({ ...extras, signature: false })}
            />
          ) : null}
        </View>
      ) : null}
      {draft.files?.map((file, index) => (
        <View key={`${index}:${file.hash}`} style={styles.file}>
          <NativeSymbol
            ios="paperclip"
            android="attach-outline"
            size={15}
            color={tokens.mutedForeground}
          />
          <Text style={[body, styles.fileName]}>{file.name}</Text>
          <Text style={caption}>{formatFileSize(file.size, i18n.locale)}</Text>
        </View>
      ))}
      {open && runId ? (
        <ThreadCardActions>
          <NativeActionButton
            label={isPost ? t`Post` : t`Send`}
            fill={false}
            busy={answer.pending && answer.input?.answer !== "deny"}
            disabled={answer.pending || !submission}
            onPress={() => submission && answer.run({ runId, answer: submission })}
          />
          <NativeActionButton
            label={t`Discard`}
            prominence="secondary"
            disabled={answer.pending}
            onPress={() => answer.run({ runId, answer: "deny" })}
          />
        </ThreadCardActions>
      ) : (
        <Text style={caption}>
          {status === "expired"
            ? t`Expired`
            : status === "discarded"
              ? t`Discarded`
              : status === "approved"
                ? t`Approved`
                : t`No longer active`}
        </Text>
      )}
      {answer.error ? (
        <Text accessibilityRole="alert" style={{ color: tokens.destructive }}>
          {errorText(answer.error, t`Couldn’t submit the draft`)}
        </Text>
      ) : null}
    </ThreadCard>
  );
}

function AddressRow({
  label,
  open,
  editable,
  isEmail,
  value,
  invalid,
  onChange,
}: {
  label: string;
  open: boolean;
  editable: boolean;
  isEmail: boolean;
  value: string;
  invalid?: boolean;
  onChange: (value: string) => void;
}) {
  const tokens = useMobileTokens();
  const body = [typeScale.body, { color: tokens.foreground }];
  return (
    <View style={[styles.recipient, { borderBottomColor: tokens.border }]}>
      <Text style={[typeScale.caption, { color: tokens.mutedForeground }]}>{label}</Text>
      {open ? (
        <TextInput
          accessibilityLabel={label}
          keyboardType={isEmail ? "email-address" : "default"}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          value={value}
          onChangeText={onChange}
          style={[
            styles.input,
            styles.recipientValue,
            ...body,
            invalid && { color: tokens.destructive },
          ]}
          editable={editable}
        />
      ) : (
        <Text style={[styles.recipientValue, ...body]}>{value}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 6 },
  headerLabel: { fontWeight: "500" },
  replyLink: { marginStart: "auto", flexDirection: "row", alignItems: "center", gap: 3 },
  pressed: { opacity: 0.6 },
  warning: { ...typeScale.secondary, borderStartWidth: 2, paddingStart: 10 },
  input: { padding: 0 },
  recipient: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  recipientValue: { flex: 1 },
  signature: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  signatureLabel: { flexGrow: 1, flexShrink: 1 },
  file: { flexDirection: "row", alignItems: "center", gap: 8 },
  fileName: { flex: 1 },
  emailMessage: { minHeight: 72, textAlignVertical: "top" },
  postMessage: { minHeight: 24, textAlignVertical: "top" },
});
