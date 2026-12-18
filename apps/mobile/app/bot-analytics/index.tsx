import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { BotAnalyticsDays } from "@rakazo/contracts";
import { BOT_ANALYTICS_DAYS, BOT_MINUTES_SAVED_MAX, hoursSaved } from "@rakazo/contracts";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView } from "react-native";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { MenuPicker } from "../../components/ui/menu-picker";
import { TextFieldDialog } from "../../components/ui/name-dialog";
import { errorText } from "../../lib/api/user-error";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native } from "../../lib/native/native";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

const MINUTE_CHOICES = [5, 10, 15, 30, 60, 120] as const;

export default function BotAnalytics() {
  const { t, i18n } = useLingui();
  const sideInsets = useSideInsets();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const [days, setDays] = useState<BotAnalyticsDays>(30);
  const read = rpcQuery("bots/analytics", { botId, days });
  const analytics = useScreenQuery(read, { enabled: Boolean(botId) });
  const [draft, setDraft] = useState<string | null>(null);
  const save = useSave({
    save: (minutes: number | null, send) => send("bots/setMinutesSaved", { botId, minutes }),
    stale: [[...read.queryKey.slice(0, -1), { botId }]],
    onSaved: () => setDraft(null),
    onFailed: (error) =>
      Alert.alert(t`Could not save minutes per request`, errorText(error, t`Try again.`)),
  });
  const number = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 });
  const data = analytics.data;
  const hours = data ? hoursSaved(data.completedRequests, data.minutesPerRequest) : null;
  const minutes = data?.minutesPerRequest ?? null;
  const parsed = Number(draft);
  const draftValid =
    draft !== null && /^\d+$/.test(draft.trim()) && parsed >= 1 && parsed <= BOT_MINUTES_SAVED_MAX;
  const minuteChoices = [
    { key: "none", label: t`Not set` },
    ...(minutes !== null && !MINUTE_CHOICES.some((choice) => choice === minutes)
      ? [{ key: String(minutes), label: t`${minutes} min` }]
      : []),
    ...MINUTE_CHOICES.map((choice) => ({ key: String(choice), label: t`${choice} min` })),
    { key: "custom", label: t`Custom…` },
  ];

  return (
    <ScrollView
      style={[{ flex: 1, backgroundColor: native.groupedPage }, sideInsets]}
      contentContainerStyle={{ padding: 16, gap: 24 }}
      contentInsetAdjustmentBehavior="automatic"
    >
      <SettingsGroup>
        <MenuPicker
          key="range"
          label={t`Time range`}
          choices={BOT_ANALYTICS_DAYS.map((value) => ({
            key: String(value),
            label: t`${plural(value, { other: "Last # days" })}`,
          }))}
          value={String(days)}
          onChange={(key) => setDays(Number(key) as BotAnalyticsDays)}
        />
      </SettingsGroup>
      {data ? (
        <>
          <SettingsGroup>
            <SettingsRow
              key="active"
              title={t`Active users`}
              value={number.format(data.activeUsers)}
            />
            <SettingsRow key="new" title={t`New users`} value={number.format(data.newUsers)} />
            <SettingsRow key="messages" title={t`Messages`} value={number.format(data.messages)} />
            <SettingsRow
              key="hours"
              title={t`Hours saved`}
              value={hours === null ? "—" : number.format(hours)}
              detail={
                data.minutesPerRequest === null
                  ? t`No time estimate yet. Set minutes saved per request to see hours saved.`
                  : t`${number.format(data.completedRequests)} completed requests × ${number.format(data.minutesPerRequest)} min ÷ 60`
              }
            />
          </SettingsGroup>
          <SettingsGroup>
            <MenuPicker
              key="minutes"
              label={t`Minutes saved per request`}
              choices={minuteChoices}
              value={minutes === null ? "none" : String(minutes)}
              disabled={save.pending}
              onChange={(key) => {
                if (key === "custom") setDraft(minutes === null ? "" : String(minutes));
                else save.run(key === "none" ? null : Number(key));
              }}
            />
          </SettingsGroup>
        </>
      ) : analytics.isError ? (
        <LoadFailure
          message={errorText(analytics.error, t`Could not load analytics`)}
          actionLabel={t`Try again`}
          onRetry={() => void analytics.refetch()}
        />
      ) : (
        <LoadingIndicator />
      )}
      {draft !== null ? (
        <TextFieldDialog
          title={t`Minutes saved per request`}
          label={t`Minutes`}
          submitLabel={t`Save`}
          value={draft}
          error={
            draft.trim() && !draftValid
              ? t`Enter a whole number from 1 to ${BOT_MINUTES_SAVED_MAX}.`
              : null
          }
          saving={save.pending}
          input={{ keyboardType: "number-pad", autoFocus: true }}
          onChange={setDraft}
          onSubmit={(value) => {
            if (draftValid) save.run(Number(value));
          }}
          onClose={() => setDraft(null)}
        />
      ) : null}
    </ScrollView>
  );
}
