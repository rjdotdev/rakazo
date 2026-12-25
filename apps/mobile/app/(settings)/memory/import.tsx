import { useLingui } from "@lingui/react/macro";
import { messageTextFits, THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { MEMORY_IMPORT_EXPORT_PROMPT, memoryImportMessage, newClientId } from "@rakazo/core";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, Text, TextInput } from "react-native";
import { SettingsGroup, SettingsRow } from "../../../components/settings/settings-group";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { MenuPicker } from "../../../components/ui/menu-picker";
import { errorText } from "../../../lib/api/user-error";
import { mobileTokens } from "../../../lib/appearance/appearance";
import { dateLocaleForUi } from "../../../lib/i18n/i18n";
import { native, useThemedStyles } from "../../../lib/native/native";
import { rpcQuery, useSave } from "../../../lib/query/query";
import { useScreenQuery } from "../../../lib/query/screen-query";
import { openFromSettingsSheet } from "../../../lib/settings/settings-sheet";

/** Brings another assistant's notes in as an ordinary message that a bot saves to memory. */
export default function MemoryImportScreen() {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const { t } = useLingui();
  const botsQuery = useScreenQuery(rpcQuery("bots/list"));
  const bots = botsQuery.data ?? [];
  const [reply, setReply] = useState("");
  const [botId, setBotId] = useState<string>();
  const [copied, setCopied] = useState(false);
  // A retry of the same message keeps its nonce, so it is never delivered twice.
  const sent = useRef<{ key: string; nonce: string }>(undefined);
  const bot = bots.find((entry) => entry.id === botId) ?? bots[0];
  const text = memoryImportMessage(reply);
  const fits = messageTextFits(text);
  const limit = new Intl.NumberFormat(dateLocaleForUi()).format(THREAD_MESSAGE_TEXT_MAX_LENGTH);
  const sending = useSave({
    save: async (target: string, send) => {
      const key = `${target}\n${text}`;
      if (sent.current?.key !== key) sent.current = { key, nonce: newClientId() };
      await send("threads/send", { botId: target, text, clientNonce: sent.current.nonce });
    },
    onSaved: (_, target) =>
      openFromSettingsSheet(router, { pathname: "/thread", params: { botId: target } }),
    closesScreen: true,
  });
  const failure = sending.error ?? botsQuery.error;
  const error = !fits
    ? t`Messages can be up to ${limit} characters.`
    : failure
      ? errorText(failure, t`Failed to send message`)
      : null;

  return (
    <SettingsScreen contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SettingsGroup>
        <SettingsRow
          key="copy"
          accessibilityRole="button"
          tinted
          title={t`Copy prompt`}
          value={copied ? t`Copied` : undefined}
          onPress={() =>
            void Clipboard.setStringAsync(MEMORY_IMPORT_EXPORT_PROMPT).then(() => setCopied(true))
          }
        />
      </SettingsGroup>
      <TextInput
        value={reply}
        onChangeText={setReply}
        accessibilityLabel={t`Reply from the other assistant`}
        placeholder={t`Reply from the other assistant`}
        placeholderTextColor={native.tertiaryLabel}
        multiline
        textAlignVertical="top"
        style={styles.input}
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <SettingsGroup>
        {bot && bots.length > 1 ? (
          <MenuPicker
            key="bot"
            label={t`Bot`}
            value={bot.id}
            choices={bots.map((entry) => ({ key: entry.id, label: entry.name }))}
            onChange={setBotId}
          />
        ) : null}
        <SettingsRow
          key="add"
          accessibilityRole="button"
          tinted
          title={t`Add to memory`}
          disabled={!bot || !reply.trim() || !fits || sending.pending}
          dimmed={!bot || !reply.trim() || !fits || sending.pending}
          onPress={() => bot && sending.run(bot.id)}
        />
      </SettingsGroup>
    </SettingsScreen>
  );
}

function createStyles() {
  return StyleSheet.create({
    content: { padding: 20, gap: 16 },
    input: {
      minHeight: 160,
      maxHeight: 320,
      borderRadius: 12,
      backgroundColor: native.fill,
      color: native.label,
      padding: 14,
      fontSize: 15,
    },
    error: { color: mobileTokens().destructive, fontSize: 13 },
  });
}
