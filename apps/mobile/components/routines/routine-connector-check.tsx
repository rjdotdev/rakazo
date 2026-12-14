import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type {
  CheckRoutineConnectorsInput,
  Routine,
  RoutineConnectorCheckResult,
  RoutineConnectorRequirement,
} from "@rakazo/contracts";
import type { CronPreset } from "@rakazo/core";
import {
  cronFromPreset,
  formatCron,
  hasRoutineConnectorSignal,
  missingRoutineConnectors,
  ROUTINE_STARTER_SCHEDULES,
} from "@rakazo/core";
import { fetchFresh } from "@rakazo/core/query";
import { cronLabels } from "@rakazo/i18n/cron";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { getActiveUiLocale } from "../../lib/i18n/i18n";
import { useMobileTokens } from "../../lib/native/native";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { routineWebTriggers } from "../../lib/routines/routine";
import type { MobileRoutineDraft } from "../../lib/routines/routine-draft";
import { draftWebTriggers } from "../../lib/routines/routine-draft";
import { SettingsGroup, SettingsLabel, SettingsRow } from "../settings/settings-group";

const DEBOUNCE_MS = 250;

function mobileConnectorCheckInput(
  botId: string,
  draft: MobileRoutineDraft,
  source: Routine | null,
): CheckRoutineConnectorsInput {
  const kept = draftWebTriggers(source, draft);
  return {
    botId,
    name: draft.name,
    prompt: draft.prompt,
    messageProvider: kept.messageProvider,
    watch: kept.watch,
  };
}

/**
 * Checks required connectors against the backend as the mobile routine draft changes, and
 * refreshes when returning from the Integrations screen.
 */
export function useMobileRoutineConnectorCheck({
  botId,
  draft,
  source,
}: {
  botId: string;
  draft: MobileRoutineDraft;
  source: Routine | null;
}) {
  const liveInput = useMemo(
    () => mobileConnectorCheckInput(botId, draft, source),
    [botId, draft, source],
  );
  const liveKey = JSON.stringify(liveInput);
  const [settled, setSettled] = useState(() => ({ key: liveKey, input: liveInput }));

  const waitingDebounce = settled.key !== liveKey;
  useTimeout(
    () => setSettled({ key: liveKey, input: liveInput }),
    waitingDebounce ? DEBOUNCE_MS : null,
    liveKey,
  );

  const activeInput = settled.input;
  const activeKey = settled.key;
  const activeInputRef = useRef(activeInput);
  activeInputRef.current = activeInput;
  const shouldQuery = hasRoutineConnectorSignal(activeInput);
  const query = useQuery(
    {
      ...rpcQuery("routines/checkConnectors", activeInput),
      enabled: shouldQuery,
      staleTime: 15_000,
    },
    queryClient,
  );

  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!focusedOnce.current) {
        focusedOnce.current = true;
        return;
      }
      const current = activeInputRef.current;
      if (hasRoutineConnectorSignal(current)) {
        void bestEffort(
          "refresh mobile routine connectors",
          fetchFresh(queryClient, rpcQuery("routines/checkConnectors", current)),
        );
      }
    }, [activeKey]),
  );

  const recheck = useCallback(async (): Promise<RoutineConnectorCheckResult | null> => {
    const freshInput = mobileConnectorCheckInput(botId, draft, source);
    setSettled({ key: JSON.stringify(freshInput), input: freshInput });
    if (!hasRoutineConnectorSignal(freshInput)) return { ready: true, connectors: [] };
    const result = await fetchFresh(queryClient, rpcQuery("routines/checkConnectors", freshInput));
    return result ?? null;
  }, [botId, draft, source]);

  const data: RoutineConnectorCheckResult | null = shouldQuery
    ? (query.data ?? null)
    : { ready: true, connectors: [] };

  return {
    data,
    checking: waitingDebounce || (shouldQuery && query.isFetching),
    recheck,
  };
}

function statusLabel(
  status: RoutineConnectorRequirement["status"],
  t: ReturnType<typeof useLingui>["t"],
): string {
  switch (status) {
    case "connected":
      return t`Connected`;
    case "needs_reconnect":
      return t`Reconnect`;
    case "pending":
      return t`Pending`;
    case "unavailable":
      return t`Unavailable`;
    default:
      return t`Connect`;
  }
}

export function RoutineStarterSection({
  onPick,
  onGuideInChat,
}: {
  onPick: (patch: { name: string; prompt: string; schedules: CronPreset[] }) => void;
  onGuideInChat?: () => void;
}) {
  const { t } = useLingui();
  const starters: Array<{
    key: string;
    label: string;
    name: string;
    prompt: string;
    schedule: CronPreset;
  }> = [
    {
      key: "inbox",
      label: t`Daily inbox brief`,
      name: t`Daily inbox brief`,
      prompt: t`Summarize unread Gmail messages and highlight anything urgent.`,
      schedule: ROUTINE_STARTER_SCHEDULES.inbox,
    },
    {
      key: "calendar",
      label: t`Morning calendar prep`,
      name: t`Morning calendar prep`,
      prompt: t`Review today's Google Calendar events and list key prep notes.`,
      schedule: ROUTINE_STARTER_SCHEDULES.calendar,
    },
    {
      key: "slack",
      label: t`Daily Slack recap`,
      name: t`Daily Slack recap`,
      prompt: t`Summarize key updates and open questions from Slack.`,
      schedule: ROUTINE_STARTER_SCHEDULES.slack,
    },
    {
      key: "weekly",
      label: t`Weekly review`,
      name: t`Weekly review`,
      prompt: t`Review recent progress and list priorities for the coming week.`,
      schedule: ROUTINE_STARTER_SCHEDULES.weekly,
    },
  ];

  return (
    <View style={{ gap: 7 }}>
      <SettingsLabel>{t`Quick start`}</SettingsLabel>
      <SettingsGroup>
        {starters.map((starter) => (
          <SettingsRow
            key={starter.key}
            title={starter.label}
            tinted
            accessibilityRole="button"
            onPress={() =>
              onPick({
                name: starter.name,
                prompt: starter.prompt,
                schedules: [starter.schedule],
              })
            }
          />
        ))}
        {onGuideInChat ? (
          <SettingsRow
            key="guide-in-chat"
            title={t`Set up in chat`}
            tinted
            chevron="right"
            accessibilityRole="button"
            onPress={onGuideInChat}
          />
        ) : null}
      </SettingsGroup>
    </View>
  );
}

export function RoutineConnectorCheck({
  check,
  checking,
  guided,
  hasDraftContent,
  onOpenIntegrations,
}: {
  check: RoutineConnectorCheckResult | null;
  checking: boolean;
  guided: boolean;
  hasDraftContent: boolean;
  onOpenIntegrations: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const connectors = check?.connectors ?? [];
  if (!guided && connectors.length === 0) return null;
  if (guided && !hasDraftContent && connectors.length === 0) return null;

  return (
    <View style={{ gap: 7 }}>
      <SettingsLabel>{t`Connectors`}</SettingsLabel>
      {connectors.length > 0 ? (
        <SettingsGroup>
          {connectors.map((item) => {
            const connected = item.status === "connected";
            return (
              <SettingsRow
                key={item.key}
                title={item.name}
                value={statusLabel(item.status, t)}
                tinted={!connected}
                chevron={connected ? undefined : "right"}
                accessibilityRole={connected ? undefined : "button"}
                onPress={connected ? undefined : onOpenIntegrations}
              />
            );
          })}
        </SettingsGroup>
      ) : checking ? (
        <SettingsGroup>
          <SettingsRow
            key="checking"
            title={t`Checking connectors…`}
            trailing={<ActivityIndicator size="small" color={tokens.mutedForeground} />}
          />
        </SettingsGroup>
      ) : (
        <SettingsGroup>
          <SettingsRow key="none" title={t`No app connections needed`} dimmed />
        </SettingsGroup>
      )}
    </View>
  );
}

export function RoutineReviewSection({
  draft,
  source,
  check,
  checking,
}: {
  draft: MobileRoutineDraft;
  source: Routine | null;
  check: RoutineConnectorCheckResult | null;
  checking: boolean;
}) {
  const { t } = useLingui();
  const kept = draftWebTriggers(source, draft);
  const labels = cronLabels(getActiveUiLocale());
  const triggers = [
    ...draft.schedules.map((preset) => formatCron(cronFromPreset(preset), labels)),
    ...routineWebTriggers(kept).map((trigger) => trigger.label),
    ...(draft.emailSenders ? [t({ message: "Email", context: "routine trigger" })] : []),
  ];
  if (!draft.name.trim() || !draft.prompt.trim() || triggers.length === 0) return null;

  const missing = missingRoutineConnectors(check);
  const connectorCount = check?.connectors.length ?? 0;
  const connectorValue = checking
    ? t`Checking…`
    : missing.length > 0
      ? t`Needs connection`
      : connectorCount > 0
        ? t`Ready`
        : t`None needed`;

  return (
    <View style={{ gap: 7 }}>
      <SettingsLabel>{t`Review`}</SettingsLabel>
      <SettingsGroup>
        <SettingsRow key="schedule" title={t`Schedule`} value={triggers.join(", ")} />
        <SettingsRow key="connectors" title={t`Connectors`} value={connectorValue} />
        <SettingsRow
          key="approvals"
          title={t`Approvals`}
          value={
            draft.useComputer ? t`Paired computer` : source?.inChat ? t`In chat` : t`Asks in chat`
          }
        />
        <SettingsRow
          key="on-failure"
          title={t`On failure`}
          value={
            draft.useComputer
              ? t`Pauses if offline or after 5 failures`
              : t`Pauses after 5 failures`
          }
        />
        <SettingsRow key="status" title={t`Status`} value={draft.active ? t`Active` : t`Paused`} />
      </SettingsGroup>
    </View>
  );
}
