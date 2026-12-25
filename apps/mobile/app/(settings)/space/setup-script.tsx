import { useLingui } from "@lingui/react/macro";
import { COMPUTER_SETUP_SCRIPT_MAX_LENGTH } from "@rakazo/contracts";
import { setupScriptText } from "@rakazo/i18n/computer-usage";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Platform, StyleSheet, Text, TextInput } from "react-native";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { LoadFailure } from "../../../components/ui/load-failure";
import { LoadingIndicator } from "../../../components/ui/loading-indicator";
import { errorText } from "../../../lib/api/user-error";
import { mobileTokens } from "../../../lib/appearance/appearance";
import { announceToScreenReader } from "../../../lib/native/announce";
import { native, useThemedStyles } from "../../../lib/native/native";
import { useScreenHeader } from "../../../lib/navigation/screen-header";
import { formRead, queryClient, rpcQuery, useSave } from "../../../lib/query/query";
import { settingsTarget } from "../../../lib/query/settings-target";

export default function SetupScriptScreen() {
  const { spaceId } = useLocalSearchParams<{ spaceId: string }>();
  return <SetupScriptEditor key={spaceId} spaceId={spaceId} />;
}

function SetupScriptEditor({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const text = setupScriptText();
  const read = rpcQuery("spaceSettings/setupScript", undefined, spaceId);
  const { data, error, refetch } = useQuery(formRead(read), queryClient);
  const [draft, setDraft] = useState<string | null>(null);
  const saveFailure = (failure: Error) => errorText(failure, text.failed);
  const save = useSave({
    target: settingsTarget(spaceId),
    stale: [read.queryKey],
    save: (script: string, send) => send("spaceSettings/setSetupScript", { script }),
    onSaved: () => router.back(),
    onFailed: (failure) => announceToScreenReader(saveFailure(failure)),
    closesScreen: true,
  });
  const script = draft ?? data?.script ?? "";
  useScreenHeader({
    title: text.label,
    action: data
      ? {
          label: t`Save`,
          disabled: script === data.script,
          busy: save.pending,
          onPress: () => save.run(script),
        }
      : null,
  });

  return (
    <SettingsScreen contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {data ? (
        <>
          <TextInput
            value={script}
            onChangeText={setDraft}
            accessibilityLabel={text.label}
            editable={!save.pending}
            maxLength={COMPUTER_SETUP_SCRIPT_MAX_LENGTH}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            textAlignVertical="top"
            style={styles.editor}
          />
          <Text style={styles.secondary}>{text.detail}</Text>
          {save.error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {saveFailure(save.error)}
            </Text>
          ) : null}
        </>
      ) : error ? (
        <LoadFailure message={errorText(error, t`Could not load`)} onRetry={() => void refetch()} />
      ) : data === undefined ? (
        <LoadingIndicator accessibilityLabel={t`Loading…`} />
      ) : null}
    </SettingsScreen>
  );
}

function createStyles() {
  return StyleSheet.create({
    content: { padding: 16, gap: 14 },
    editor: {
      minHeight: 240,
      borderRadius: 12,
      backgroundColor: native.fill,
      color: native.label,
      padding: 14,
      fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
      fontSize: 14,
      lineHeight: 20,
    },
    secondary: { color: native.secondaryLabel, fontSize: 13 },
    error: { color: mobileTokens().destructive, fontSize: 13 },
  });
}
