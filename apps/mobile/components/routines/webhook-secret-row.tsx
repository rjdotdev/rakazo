import { useLingui } from "@lingui/react/macro";
import { WEBHOOK_SECRET_MAX_LENGTH, WEBHOOK_SECRET_MIN_LENGTH } from "@rakazo/contracts";
import { errorCode } from "@rakazo/core";
import { useIsFocused } from "expo-router";
import { useRef, useState } from "react";
import { Alert, Modal, Platform, Text, TextInput, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { native, useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { beginWebhookKeyReplace } from "../../lib/routines/webhook-key-state";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsRow } from "../settings/settings-group";

/** Lets the bot creator save a provider-issued signing secret from mobile with confirmation. */
export function WebhookSecretRow({ botId }: { botId: string }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const focused = useRef(false);
  focused.current = useIsFocused();
  const saveSecret = useSave({
    save: async (secret: string, send) => {
      const finish = beginWebhookKeyReplace(botId);
      try {
        return await send("bots/setWebhookSecret", { botId, secret });
      } finally {
        finish();
      }
    },
    onSaved: () => {
      setDraft("");
      setOpen(false);
      if (focused.current) Alert.alert(t`Signing secret updated`);
    },
    onFailed: (error) => {
      if (!focused.current) return;
      Alert.alert(
        errorCode(error) === "FORBIDDEN"
          ? t`Only the bot's creator can set its webhook key.`
          : errorText(error, t`Could not save the signing secret`),
      );
    },
  });

  function confirmSave(raw: string) {
    const trimmed = raw.trim();
    if (trimmed.length < WEBHOOK_SECRET_MIN_LENGTH || trimmed.length > WEBHOOK_SECRET_MAX_LENGTH) {
      Alert.alert(
        t`Signing secret`,
        t`Use ${WEBHOOK_SECRET_MIN_LENGTH} to ${WEBHOOK_SECRET_MAX_LENGTH} characters.`,
      );
      return;
    }
    Alert.alert(
      t`Replace bot signing secret?`,
      t`This immediately replaces the secret shared by all webhook and Git event routines on this bot.`,
      [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Replace secret`,
          style: "destructive",
          onPress: () => saveSecret.run(trimmed),
        },
      ],
    );
  }

  function press() {
    if (saveSecret.pending) return;
    if (Platform.OS === "ios") {
      Alert.prompt(
        t`Signing secret`,
        undefined,
        [
          { text: t`Cancel`, style: "cancel" },
          {
            text: t`Save secret`,
            isPreferred: true,
            onPress: (value) => confirmSave(value ?? ""),
          },
        ],
        "secure-text",
      );
      return;
    }
    setOpen(true);
  }

  const trimmed = draft.trim();
  const canSave =
    trimmed.length >= WEBHOOK_SECRET_MIN_LENGTH &&
    trimmed.length <= WEBHOOK_SECRET_MAX_LENGTH &&
    !saveSecret.pending;

  return (
    <>
      <SettingsRow
        key="use-existing-secret"
        accessibilityRole="button"
        tinted
        title={t`Use existing secret`}
        onPress={press}
      />
      {Platform.OS !== "ios" && open ? (
        <Modal
          transparent
          animationType="fade"
          onRequestClose={() => {
            if (!saveSecret.pending) {
              setDraft("");
              setOpen(false);
            }
          }}
        >
          <View
            style={{ flex: 1, justifyContent: "center", padding: 24, backgroundColor: native.fill }}
          >
            <View
              accessibilityViewIsModal
              style={{ padding: 24, gap: 16, borderRadius: 16, backgroundColor: tokens.card }}
            >
              <Text style={{ color: tokens.foreground, fontSize: 18 }}>{t`Signing secret`}</Text>
              <TextInput
                autoFocus
                secureTextEntry
                autoComplete="off"
                autoCorrect={false}
                accessibilityLabel={t`Signing secret`}
                value={draft}
                onChangeText={setDraft}
                maxLength={WEBHOOK_SECRET_MAX_LENGTH}
                style={{ minHeight: 44, color: tokens.foreground }}
              />
              <NativeActionButton
                label={saveSecret.pending ? t`Saving…` : t`Save secret`}
                disabled={!canSave}
                busy={saveSecret.pending}
                onPress={() => confirmSave(trimmed)}
              />
              <NativeActionButton
                label={t`Cancel`}
                prominence="plain"
                disabled={saveSecret.pending}
                onPress={() => {
                  setDraft("");
                  setOpen(false);
                }}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}
