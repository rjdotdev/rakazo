import { useLingui } from "@lingui/react/macro";
import { BOT_ANALYTICS_RANGES } from "@rakazo/contracts";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView } from "react-native";
import { NativeSegmentedControl } from "../../components/native/native-segmented-control";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { EmptyState } from "../../components/ui/empty-state";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native } from "../../lib/native/native";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

type Days = (typeof BOT_ANALYTICS_RANGES)[number];

/** How many people used a shared bot lately, opened from its profile by its owner or a Space owner. */
export default function BotAnalytics() {
  const sideInsets = useSideInsets();
  const { t, i18n } = useLingui();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const [days, setDays] = useState<Days>(30);
  const query = useScreenQuery(rpcQuery("bots/analytics", { botId, days }), {
    enabled: Boolean(botId),
  });
  const analytics = query.data;
  const count = new Intl.NumberFormat(i18n.locale || undefined);
  const ranges: Record<Days, string> = { 7: t`7 days`, 30: t`30 days`, 90: t`90 days` };

  return (
    <ScrollView
      style={[{ flex: 1, backgroundColor: native.groupedPage }, sideInsets]}
      contentContainerStyle={{ padding: 16, gap: 24 }}
      contentInsetAdjustmentBehavior="automatic"
    >
      <NativeSegmentedControl
        accessibilityLabel={t`Date range`}
        value={String(days)}
        onChange={(value) => setDays(Number(value) as Days)}
        options={BOT_ANALYTICS_RANGES.map((range) => ({
          value: String(range),
          label: ranges[range],
        }))}
      />
      {analytics === null ? (
        <EmptyState message={t`Only you can use this bot, so there's nothing to show.`} />
      ) : query.isError && !analytics ? (
        <EmptyState message={t`Analytics couldn't load.`} />
      ) : (
        <SettingsGroup>
          <SettingsRow
            key="unique"
            title={t`Unique users`}
            value={analytics ? count.format(analytics.uniqueUsers) : undefined}
          />
          <SettingsRow
            key="new"
            title={t`New users`}
            value={analytics ? count.format(analytics.newUsers) : undefined}
          />
        </SettingsGroup>
      )}
    </ScrollView>
  );
}
