import { Trans, useLingui } from "@lingui/react/macro";
import type { MeetingSafetyConfig, MeetingUntrustedPolicy } from "@rakazo/contracts";
import { meetingSafetyConfigSummary } from "@rakazo/i18n/meeting";
import { Button, Input, SectionHeading, ToggleGroup, ToggleGroupItem } from "@rakazo/ui-web";
import type { QueryKey } from "@tanstack/react-query";
import { ChevronDown, Shield, X } from "lucide-react";
import { useState } from "react";
import { ErrorNotice } from "../../../components/ErrorNotice";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorDetails } from "../../../lib/query/user-error";

type SafetyUpdate = { safety: MeetingSafetyConfig; clearDomain?: boolean };

export function MeetingSafety({
  botId,
  safety,
  organizationTrustedDomains,
  listKey,
}: {
  botId: string;
  safety: MeetingSafetyConfig;
  organizationTrustedDomains: readonly string[];
  listKey: QueryKey;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [open, setOpen] = useState(false);
  const [domainInput, setDomainInput] = useState("");

  const save = useSave<SafetyUpdate>({
    save: ({ safety: next }, rpc) => rpc.meetings.updateSafety({ botId, safety: next }),
    stale: [listKey, queries.meetingCalendar.upcoming.queryKey({ input: { botId } })],
    onSaved: (_saved, input) => {
      if (input.clearDomain) setDomainInput("");
    },
  });

  const update = (patch: Partial<MeetingSafetyConfig>) =>
    save.run({ safety: { ...safety, ...patch } });
  const summary = meetingSafetyConfigSummary(safety);

  return (
    <section className="border-t border-border pt-3">
      <SectionHeading className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          className="-ms-2 justify-start"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Shield className="size-4" />
          <Trans>Safety</Trans>
          <ChevronDown className={open ? "size-4 rotate-180" : "size-4"} />
        </Button>
        {!open && summary ? (
          <span className="truncate text-body-sm font-normal text-muted-foreground">{summary}</span>
        ) : null}
      </SectionHeading>
      {open ? (
        <div className="flex flex-col gap-3 pt-2">
          {save.error ? (
            <ErrorNotice error={errorDetails(save.error, t`Could not update safety settings`)} />
          ) : null}
          <SettingsGroup>
            <SettingsSwitchRow
              label={<Trans>Listen-only</Trans>}
              description={<Trans>Join silently to transcribe only.</Trans>}
              checked={safety.listenOnly}
              disabled={save.pending}
              onCheckedChange={(listenOnly) => update({ listenOnly })}
            />
            <SettingsSwitchRow
              label={<Trans>No interaction</Trans>}
              description={<Trans>Block speaking, chat, and reactions.</Trans>}
              checked={safety.listenOnly || safety.noInteraction}
              disabled={save.pending || safety.listenOnly}
              onCheckedChange={(noInteraction) => update({ noInteraction })}
            />
            <SettingsSwitchRow
              label={<Trans>Camera off</Trans>}
              description={<Trans>Keep the bot camera disabled.</Trans>}
              checked={safety.cameraOff}
              disabled={save.pending}
              onCheckedChange={(cameraOff) => update({ cameraOff })}
            />
            <SettingsSwitchRow
              label={<Trans>Trusted meetings only</Trans>}
              description={<Trans>Verify organizer and domain before joining.</Trans>}
              checked={safety.trustedMeetingCheck}
              disabled={save.pending}
              onCheckedChange={(trustedMeetingCheck) => update({ trustedMeetingCheck })}
            />
            {safety.trustedMeetingCheck ? (
              <SettingsRow
                label={<Trans>Untrusted meetings</Trans>}
                control={
                  <ToggleGroup
                    variant="segmented"
                    size="sm"
                    spacing={1}
                    className="grid grid-cols-2"
                    aria-label={t`Untrusted meetings`}
                    value={[safety.untrustedPolicy]}
                    disabled={save.pending}
                    onValueChange={(values) => {
                      const next = values[0] as MeetingUntrustedPolicy | undefined;
                      if (next && next !== safety.untrustedPolicy) {
                        update({ untrustedPolicy: next });
                      }
                    }}
                  >
                    <ToggleGroupItem value="downgrade">
                      <Trans>Downgrade</Trans>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="block">
                      <Trans>Block</Trans>
                    </ToggleGroupItem>
                  </ToggleGroup>
                }
              />
            ) : null}
          </SettingsGroup>

          {safety.trustedMeetingCheck ? (
            <div className="flex flex-col gap-2">
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = domainInput.trim();
                  if (!trimmed || save.pending) return;
                  save.run({
                    safety: { ...safety, trustedDomains: [...safety.trustedDomains, trimmed] },
                    clearDomain: true,
                  });
                }}
              >
                <Input
                  size="sm"
                  aria-label={t`Trusted domains`}
                  placeholder="example.com"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={domainInput}
                  disabled={save.pending}
                  onChange={(event) => {
                    save.reset();
                    setDomainInput(event.target.value);
                  }}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  disabled={save.pending || !domainInput.trim()}
                >
                  <Trans>Add</Trans>
                </Button>
              </form>
              {safety.trustedDomains.length > 0 ? (
                <SettingsGroup as="ul">
                  {safety.trustedDomains.map((domain) => (
                    <li
                      key={domain}
                      className="flex items-center justify-between gap-2 py-1.5 ps-3 pe-1.5"
                    >
                      <span className="min-w-0 truncate text-body-sm">{domain}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground"
                        aria-label={t`Remove ${domain}`}
                        disabled={save.pending}
                        onClick={() =>
                          update({
                            trustedDomains: safety.trustedDomains.filter((item) => item !== domain),
                          })
                        }
                      >
                        <X className="size-3.5" />
                      </Button>
                    </li>
                  ))}
                </SettingsGroup>
              ) : organizationTrustedDomains.length > 0 ? (
                <p className="text-body-sm text-muted-foreground">
                  <Trans>Using organization domains: {organizationTrustedDomains.join(", ")}</Trans>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
