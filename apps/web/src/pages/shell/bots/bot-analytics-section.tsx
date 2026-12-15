import { Trans, useLingui } from "@lingui/react/macro";
import { BOT_ANALYTICS_RANGES } from "@rakazo/contracts";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { useSpaceQueries } from "../../../lib/query/query";
import { PanelSection } from "./bot-settings-sections";

type Days = (typeof BOT_ANALYTICS_RANGES)[number];

/** How many people used a shared bot lately; its owner and Space owners see it. */
export function BotAnalyticsSection({ botId }: { botId: string }) {
  const { t, i18n } = useLingui();
  const [days, setDays] = useState<Days>(30);
  const queries = useSpaceQueries();
  const { data } = useQuery({
    ...queries.bots.analytics.queryOptions({ input: { botId, days } }),
    placeholderData: (previous) => previous,
  });
  if (!data) return null;
  const count = new Intl.NumberFormat(i18n.locale || undefined);
  const ranges: Record<Days, string> = {
    7: t`Last 7 days`,
    30: t`Last 30 days`,
    90: t`Last 90 days`,
  };

  return (
    <PanelSection
      label={<Trans>Analytics</Trans>}
      action={
        <OptionSelect
          size="sm"
          className="w-auto"
          aria-label={t`Date range`}
          value={String(days)}
          options={BOT_ANALYTICS_RANGES.map((range) => ({
            value: String(range),
            label: ranges[range],
          }))}
          onValueChange={(value) => setDays(Number(value) as Days)}
        />
      }
    >
      <dl data-testid="bot-analytics" className="grid grid-cols-2 gap-2">
        <Stat label={<Trans>Unique users</Trans>} value={count.format(data.uniqueUsers)} />
        <Stat label={<Trans>New users</Trans>} value={count.format(data.newUsers)} />
      </dl>
    </PanelSection>
  );
}

function Stat({ label, value }: { label: ReactNode; value: string }) {
  return (
    <div className="rounded-xl bg-muted/50 px-4 py-3">
      <dt className="text-body-sm text-muted-foreground">{label}</dt>
      <dd className="text-heading2 font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
