import { ph, t } from "@lingui/core/macro";
import type { Routine, RoutineEventTrigger } from "@rakazo/contracts";
import { formatCron, formatRoutineEnd } from "@rakazo/core";
import type { WebhookPresetId } from "@rakazo/core/routine-presets";
import {
  webhookFiltersWithoutPreset,
  webhookPresetById,
  webhookPresetFromFilters,
} from "@rakazo/core/routine-presets";
import { cronLabels } from "@rakazo/i18n/cron";
import { routineEventFilterText, routineMessageTriggerLabel } from "@rakazo/i18n/routine-event";
import { dateLocaleForUi, getActiveUiLocale } from "../i18n/i18n";

/** Triggers set up on web. Mobile lists them and can remove them; of these it adds only a webhook. */
export type RoutineWebTrigger = "webhookEnabled" | "githubEnabled" | "messageProvider" | "watch";

/** The routine's web-only triggers with their names, in the order the routine lists them. */
export function routineWebTriggers(
  routine: Pick<Routine, RoutineWebTrigger> & Partial<Pick<Routine, "eventFilters">>,
): Array<{ key: RoutineWebTrigger; label: string; webhookPreset?: WebhookPresetId | null }> {
  const webhookPreset = routine.webhookEnabled
    ? webhookPresetById(webhookPresetFromFilters(routine.eventFilters))
    : undefined;
  return [
    ...(routine.webhookEnabled
      ? [
          {
            key: "webhookEnabled" as const,
            label: webhookPreset ? t`${webhookPreset.name} webhook` : t`Webhook`,
            webhookPreset: webhookPreset?.id ?? null,
          },
        ]
      : []),
    ...(routine.githubEnabled ? [{ key: "githubEnabled" as const, label: t`Git event` }] : []),
    ...(routine.messageProvider
      ? [
          {
            key: "messageProvider" as const,
            label: routineMessageTriggerLabel(routine.messageProvider),
          },
        ]
      : []),
    ...(routine.watch ? [{ key: "watch" as const, label: t`When something changes` }] : []),
  ];
}

const EVENT_TRIGGER: Partial<Record<RoutineWebTrigger, RoutineEventTrigger>> = {
  webhookEnabled: "webhook",
  githubEnabled: "git",
  messageProvider: "chat",
  watch: "watch",
};

interface RoutineTriggerEntry {
  key: string;
  label: string;
  isWebhook?: boolean;
  webhookPreset?: WebhookPresetId | null;
}

function routineEventTriggerEntries(routine: Routine): RoutineTriggerEntry[] {
  const locale = getActiveUiLocale();
  const displayFilters = webhookFiltersWithoutPreset(routine.eventFilters);
  const narrowed = (label: string, trigger: RoutineEventTrigger | undefined) => {
    const words = trigger ? routineEventFilterText(trigger, displayFilters[trigger], locale) : "";
    return words ? t`${label} with ${words}` : label;
  };
  const web = routineWebTriggers(routine);
  const pick = (keys: RoutineWebTrigger[]): RoutineTriggerEntry[] =>
    web
      .filter((trigger) => keys.includes(trigger.key))
      .map((trigger) => ({
        key: trigger.key,
        label: narrowed(trigger.label, EVENT_TRIGGER[trigger.key]),
        ...(trigger.key === "webhookEnabled"
          ? { isWebhook: true, webhookPreset: trigger.webhookPreset }
          : {}),
      }));
  return [
    ...pick(["webhookEnabled", "githubEnabled", "messageProvider"]),
    ...(routine.emailSenders
      ? [{ key: "email", label: narrowed(t`When an email arrives`, "email") }]
      : []),
    ...pick(["watch"]),
  ];
}

/** The triggers that aren't schedules, by name, each with what narrows its events. */
export function routineTriggerNames(routine: Routine): string[] {
  return routineEventTriggerEntries(routine).map((entry) => entry.label);
}

function routineTriggers(routine: Routine): string {
  const labels = cronLabels(getActiveUiLocale());
  const end = routine.endsAt
    ? formatRoutineEnd(routine.endsAt, routine.timezone, dateLocaleForUi())
    : null;
  return [
    ...routine.crons.map((cron) => formatCron(cron, labels)),
    ...routineTriggerNames(routine),
    ...(end ? [t`until ${end}`] : []),
  ].join(", ");
}

/** Triggers with their zone in parentheses, or whichever of the two exists. */
function routineSchedule(routine: Routine, zone: string | undefined): string {
  const triggers = routineTriggers(routine);
  return triggers && zone ? `${triggers} (${zone})` : triggers || zone || "";
}

/** Structured trigger rows for a routine's detail, keeping trigger identity separate from labels. */
export function routineTriggerEntries(
  routine: Routine,
  deviceTimeZone: string | undefined,
): RoutineTriggerEntry[] {
  const labels = cronLabels(getActiveUiLocale());
  const zone = routine.timezone === deviceTimeZone ? "" : ` (${routine.timezone})`;
  return [
    ...routine.crons.map((cron, index) => ({
      key: `cron:${index}:${cron}`,
      label: `${formatCron(cron, labels)}${zone}`,
    })),
    ...routineEventTriggerEntries(routine),
  ];
}

/** One line per trigger for a routine's detail; schedules name their zone when it isn't the device's. */
export function routineTriggerRows(routine: Routine, deviceTimeZone: string | undefined): string[] {
  return routineTriggerEntries(routine, deviceTimeZone).map((entry) => entry.label);
}

/**
 * A list row: the schedule, its zone only when it isn't the device's, "Paused" only when paused,
 * and its owner's name only when it is another member's.
 */
export function routineRowDetail(routine: Routine, deviceTimeZone: string | undefined): string {
  return [
    routineSchedule(routine, routine.timezone === deviceTimeZone ? undefined : routine.timezone),
    routine.active ? (routine.scheduleDelayed ? t`Schedule delayed` : "") : t`Paused`,
    routine.runsAs && !routine.runsAs.isViewer ? routine.runsAs.name : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** A list row's name for screen readers, with whether its switch is on. */
export function routineRowLabel(routine: Routine): string {
  return routine.active
    ? t`${ph({ name: routine.name })}, On`
    : t`${ph({ name: routine.name })}, Off`;
}

/** The device's IANA time zone, or undefined when the runtime can't tell. */
export function deviceTimeZone(): string | undefined {
  try {
    return globalThis.Intl?.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
