import { useLingui } from "@lingui/react/macro";
import { setupScriptSaveError, setupScriptText } from "@rakazo/i18n/computer-usage";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, usePreventRemove, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Platform, StyleSheet, Text, TextInput } from "react-native";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { LoadFailure } from "../../../components/ui/load-failure";
import { LoadingIndicator } from "../../../components/ui/loading-indicator";
import { errorText } from "../../../lib/api/user-error";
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
  // Null while the box shows what is saved, so a refresh replaces only unedited text.
  const [draft, setDraft] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const save = useSave({
    target: settingsTarget(spaceId),
    stale: [read.queryKey],
    save: (script: string, send) => send("spaceSettings/setSetupScript", { script }),
    onSaved: () => setClosing(true),
    // A long script can push text on the page out of sight.
    onFailed: (failure, script) => Alert.alert(setupScriptSaveError(failure, script)),
    closesScreen: true,
  });
  const script = draft ?? data?.script ?? "";
  const unsaved = Boolean(data) && script !== data?.script;

  useEffect(() => {
    if (closing) router.back();
  }, [closing, router]);

  usePreventRemove(unsaved && !closing && !discarding, ({ repeat }) => {
    // A save in flight decides the outcome; discarding now could not stop it.
    if (save.pending) return;
    Alert.alert(t`Discard changes?`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      {
        text: t`Discard`,
        style: "destructive",
        onPress: () => {
          setDiscarding(true);
          repeat();
        },
      },
    ]);
  });

  useScreenHeader({
    title: text.label,
    action: data
      ? {
          label: t`Save`,
          disabled: !unsaved,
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
            onChangeText={(next) => setDraft(next === data.script ? null : next)}
            accessibilityLabel={text.label}
            editable={!save.pending}
            keyboardType="ascii-capable"
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            textAlignVertical="top"
            style={styles.editor}
          />
          <Text style={styles.secondary}>{text.detail}</Text>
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
  });
}
