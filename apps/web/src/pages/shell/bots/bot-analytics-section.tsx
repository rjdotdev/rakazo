import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { BotAnalytics, BotAnalyticsDays } from "@rakazo/contracts";
import { BOT_ANALYTICS_DAYS, BOT_MINUTES_SAVED_MAX, hoursSaved } from "@rakazo/contracts";
import { Button, Field, FieldLabel, Input, OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { PanelSection, SettingsCard } from "./bot-settings-sections";

export function BotAnalyticsSection({ botId }: { botId: string }) {
  const { i18n, t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const [days, setDays] = useState<BotAnalyticsDays>(30);
  const [minutes, setMinutes] = useState("");
  const options = queries.bots.analytics.queryOptions({ input: { botId, days } });
  const { data, isError, error, refetch, isFetching } = useQuery(options);
  const save = useSave({
    save: (value: number | null, rpc) => rpc.bots.setMinutesSaved({ botId, minutes: value }),
    stale: [queries.bots.analytics.key({ input: { botId } })],
    failed: t`Could not save minutes per request`,
    onSaved: () => setMinutes(""),
  });
  const number = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 });
  const parsed = Number(minutes);
  const valid = /^\d+$/.test(minutes.trim()) && parsed >= 1 && parsed <= BOT_MINUTES_SAVED_MAX;

  return (
    <PanelSection
      label={<Trans>Analytics</Trans>}
      action={
        <OptionSelect
          aria-label={t`Time range`}
          className="w-fit"
          size="sm"
          value={String(days)}
          options={BOT_ANALYTICS_DAYS.map((value) => ({
            value: String(value),
            label: t`${plural(value, { other: "Last # days" })}`,
          }))}
          onValueChange={(next) => {
            if (next) setDays(Number(next) as BotAnalyticsDays);
          }}
        />
      }
    >
      {data ? (
        <SettingsCard>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 py-3 text-body-sm">
            <Stat label={t`Active users`} value={number.format(data.activeUsers)} />
            <Stat label={t`New users`} value={number.format(data.newUsers)} />
            <Stat label={t`Messages`} value={number.format(data.messages)} />
            <Stat label={t`Hours saved`} value={hoursValue(data, number)} />
          </dl>
          <div className="space-y-2 border-t border-border/60 py-3 text-body-sm">
            {data.minutesPerRequest === null ? (
              <p className="text-muted-foreground">
                <Trans>
                  No time estimate yet. Set minutes saved per request to see hours saved.
                </Trans>
              </p>
            ) : (
              <p data-testid="hours-saved-formula" className="text-muted-foreground">
                <Trans>
                  {number.format(data.completedRequests)} completed requests ×{" "}
                  {number.format(data.minutesPerRequest)} min ÷ 60 ={" "}
                  {number.format(hoursSaved(data.completedRequests, data.minutesPerRequest) ?? 0)} h
                </Trans>
              </p>
            )}
            <Field orientation="horizontal" className="items-center gap-2">
              <FieldLabel
                htmlFor={`${id}-minutes`}
                className="shrink-0 font-normal text-foreground"
              >
                <Trans>Minutes saved per request</Trans>
              </FieldLabel>
              <Input
                id={`${id}-minutes`}
                inputMode="numeric"
                className="w-20"
                value={minutes}
                placeholder={data.minutesPerRequest === null ? "" : String(data.minutesPerRequest)}
                disabled={save.pending}
                onChange={(event) => setMinutes(event.target.value)}
              />
              <Button
                type="button"
                size="sm"
                disabled={!valid || save.pending}
                onClick={() => save.run(parsed)}
              >
                <Trans>Save</Trans>
              </Button>
              {data.minutesPerRequest === null ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={save.pending}
                  onClick={() => save.run(null)}
                >
                  <Trans>Clear</Trans>
                </Button>
              )}
            </Field>
          </div>
        </SettingsCard>
      ) : isError ? (
        <Notice tone="error">
          <div className="flex items-center justify-between gap-2">
            <span>{errorText(error, t`Could not load analytics`)}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <Trans>Try again</Trans>
            </Button>
          </div>
        </Notice>
      ) : null}
    </PanelSection>
  );
}

function hoursValue(data: BotAnalytics, number: Intl.NumberFormat) {
  const hours = hoursSaved(data.completedRequests, data.minutesPerRequest);
  return hours === null ? "—" : number.format(hours);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-label text-muted-foreground">{label}</dt>
      <dd className="text-heading3 font-medium text-foreground">{value}</dd>
    </div>
  );
}
