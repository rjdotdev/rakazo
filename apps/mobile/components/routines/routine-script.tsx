import { useLingui } from "@lingui/react/macro";
import { runStatusLabel } from "@rakazo/i18n/activity";
import { Platform, Text, View } from "react-native";
import { useDateLocale } from "../../lib/i18n/i18n";
import { native, useMobileTokens } from "../../lib/native/native";
import { useRoutineRuns } from "../../lib/routines/routine-runs";
import { SettingsLabel } from "../settings/settings-group";

export function RoutineScript({ routineId }: { routineId: string }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const dateLocale = useDateLocale();
  const { script } = useRoutineRuns(routineId);
  if (!script) return null;
  const { code, replay } = script;
  const at = replay && new Date(replay.at).toLocaleString(dateLocale);
  return (
    <View style={{ gap: 7 }}>
      <SettingsLabel>{t`Script`}</SettingsLabel>
      <Text
        selectable
        style={{
          color: tokens.foreground,
          fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
          fontSize: 13,
          lineHeight: 19,
          borderRadius: 16,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: native.groupedCell,
          padding: 16,
        }}
      >
        {code ?? t`Source withheld for privacy.`}
      </Text>
      {replay ? (
        <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: 16 }}>
          <Text style={{ flex: 1, color: tokens.mutedForeground, fontSize: 13 }}>
            {t`Last replayed ${at}`}
          </Text>
          <Text style={{ color: tokens.mutedForeground, fontSize: 13 }}>
            {replay.quiet ? t`No reply` : runStatusLabel("completed")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
