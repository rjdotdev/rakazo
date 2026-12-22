import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Alert, StyleSheet, Text, TextInput } from "react-native";
import { mailSendErrorText } from "../../lib/api/user-error";
import { MAIL_SEND_TIMEOUT_MS } from "../../lib/mail/reply";
import { native, useThemedStyles } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { FormModalSheet } from "../native/form-modal-sheet";

export function ComposeMail({
  mailboxId,
  address,
  stale,
  onClose,
}: {
  mailboxId: string;
  address: string;
  stale: readonly (readonly unknown[])[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const recipients = to.split(/[,;\s]+/).filter(Boolean);
  const send = useSave({
    save: async (_: undefined, request) => {
      await request(
        "mail/send",
        { mailboxId, to: recipients, subject: subject.trim(), text: text.trim() },
        { timeoutMs: MAIL_SEND_TIMEOUT_MS },
      );
    },
    stale,
    onSaved: onClose,
    onFailed: (cause) => Alert.alert(t`Mail`, mailSendErrorText(cause, t`Couldn't send email`)),
  });

  return (
    <FormModalSheet
      title={t`New email`}
      confirmLabel={t`Send`}
      canConfirm={Boolean(recipients.length && subject.trim() && text.trim())}
      busy={send.pending}
      onClose={onClose}
      onConfirm={() => send.run(undefined)}
    >
      <Text style={styles.from}>{`${t`From:`} ${address}`}</Text>
      <TextInput
        style={styles.input}
        value={to}
        onChangeText={setTo}
        placeholder={t`To`}
        accessibilityLabel={t`To`}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
      />
      <TextInput
        style={styles.input}
        value={subject}
        onChangeText={setSubject}
        placeholder={t`Subject`}
        accessibilityLabel={t`Subject`}
      />
      <TextInput
        style={[styles.input, styles.body]}
        value={text}
        onChangeText={setText}
        placeholder={t`Message`}
        accessibilityLabel={t`Message`}
        multiline
      />
    </FormModalSheet>
  );
}

function createStyles() {
  return StyleSheet.create({
    input: {
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      backgroundColor: native.groupedCell,
      color: native.label,
      fontSize: 16,
    },
    from: { fontSize: 14, color: native.secondaryLabel },
    body: { minHeight: 180, textAlignVertical: "top" },
  });
}
