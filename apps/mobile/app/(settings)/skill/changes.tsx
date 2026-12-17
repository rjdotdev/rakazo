import { useLingui } from "@lingui/react/macro";
import type { AgentSkillEdit } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { NativeActionButton } from "../../../components/native/native-action-button";
import { SettingsGroup } from "../../../components/settings/settings-group";
import { SettingsScreen } from "../../../components/settings/settings-screen";
import { LoadFailure } from "../../../components/ui/load-failure";
import { LoadingIndicator } from "../../../components/ui/loading-indicator";
import { useSpaceChanges } from "../../../lib/api/roster-signals";
import { errorText } from "../../../lib/api/user-error";
import { mobileTokens } from "../../../lib/appearance/appearance";
import { announceToScreenReader } from "../../../lib/native/announce";
import { native, useThemedStyles } from "../../../lib/native/native";
import { useScreenHeader } from "../../../lib/navigation/screen-header";
import { formRead, queryClient, rpcQuery, useSave } from "../../../lib/query/query";

export default function SkillChangesRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return id ? <SkillChangesScreen id={id} /> : <Redirect href="/skills" />;
}

function SkillChangesScreen({ id }: { id: string }) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const read = formRead(rpcQuery("agentSkills/history", { skillId: id }));
  const query = useQuery(read, queryClient);
  const edits = query.data ?? null;
  useSpaceChanges("capabilities", () => query.refetch(), true);
  const reapply = useSave({
    save: (input: { editId: string; undo: boolean }, send) =>
      send(input.undo ? "agentSkills/rollBack" : "agentSkills/redo", {
        skillId: id,
        editId: input.editId,
      }),
    onSaved: (saved) => queryClient.setQueryData(read.queryKey, saved),
    onFailed: (failure) =>
      announceToScreenReader(errorText(failure, t`Could not change this skill`)),
  });

  useScreenHeader({ title: t`Changes`, action: null });

  if (!edits) {
    return (
      <SettingsScreen contentContainerStyle={styles.content}>
        {query.error ? (
          <LoadFailure
            message={errorText(query.error, t`Could not load changes`)}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <LoadingIndicator accessibilityLabel={t`Loading…`} />
        )}
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen contentContainerStyle={styles.content}>
      {edits.length === 0 ? <Text style={styles.empty}>{t`No changes yet`}</Text> : null}
      {edits.map((edit) => (
        <SettingsGroup key={edit.id} label={edit.editor === "bot" ? t`Bot` : t`Member`}>
          <Text style={styles.when}>
            {new Date(edit.createdAt).toLocaleString()}
            {edit.undone ? `\n${t`Rolled back`}` : ""}
          </Text>
          <EditLines edit={edit} />
          {edit.canRollBack || edit.canRedo ? (
            <View style={styles.action}>
              <NativeActionButton
                disabled={reapply.pending}
                fill={false}
                label={edit.canRedo ? t`Redo` : t`Roll back`}
                onPress={() => reapply.run({ editId: edit.id, undo: edit.canRollBack })}
              />
            </View>
          ) : null}
        </SettingsGroup>
      ))}
      {reapply.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorText(reapply.error, t`Could not change this skill`)}
        </Text>
      ) : null}
    </SettingsScreen>
  );
}

function EditLines({ edit }: { edit: AgentSkillEdit }) {
  const styles = useThemedStyles(createStyles);
  const { t } = useLingui();
  return (
    <View accessibilityLabel={t`Lines changed`} style={styles.lines}>
      {edit.lines.map((line, index) => (
        <Text
          key={index}
          style={[
            styles.line,
            line.kind === "added" && styles.added,
            line.kind === "removed" && styles.removed,
          ]}
        >
          {`${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "} ${line.text}`}
        </Text>
      ))}
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    content: { padding: 16, gap: 14 },
    lines: { padding: 12 },
    line: { color: native.label, fontFamily: "Menlo", fontSize: 13, lineHeight: 18 },
    added: { backgroundColor: "rgba(52, 199, 89, 0.18)" },
    removed: { backgroundColor: "rgba(255, 59, 48, 0.18)" },
    action: { padding: 12 },
    when: { color: native.secondaryLabel, fontSize: 13, padding: 12, paddingBottom: 0 },
    empty: { color: native.secondaryLabel, textAlign: "center" },
    error: { color: mobileTokens().destructive, fontSize: 13 },
  });
}
