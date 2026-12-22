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
  const { code, replay, tokens: usage } = script;
  const percent = usage ? Math.abs(usage.percent) : 0;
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
      {usage ? (
        <View
          style={{
            gap: 10,
            borderRadius: 16,
            borderCurve: "continuous",
            backgroundColor: native.groupedCell,
            padding: 16,
          }}
        >
          <Text style={{ color: tokens.mutedForeground, fontSize: 13 }}>{t`Tokens per run`}</Text>
          {[
            { label: t`Writing script`, value: usage.writing },
            { label: t`Replaying script`, value: usage.replaying },
          ].map(({ label, value }) => (
            <View key={label} style={{ gap: 6 }}>
              <Text style={{ color: tokens.foreground, fontSize: 15 }}>{label}</Text>
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  width: `${(value / Math.max(usage.writing, usage.replaying)) * 100}%`,
                  backgroundColor: tokens.foreground,
                }}
              />
            </View>
          ))}
          <Text style={{ color: tokens.foreground, fontSize: 15 }}>
            {usage.percent < 0
              ? t`${percent}% fewer tokens`
              : usage.percent > 0
                ? t`${percent}% more tokens`
                : t`Same token use`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
