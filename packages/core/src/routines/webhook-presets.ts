import type { RoutineEventFilters, RoutineEventWhere } from "@rakazo/contracts";

type WebhookPresetSignatureScheme = "hex-sha256" | "comma-v1-hex-sha256";

export const WEBHOOK_PRESET_FILTER_FIELD = "webhook_preset";

export interface WebhookPreset {
  readonly id: WebhookPresetId;
  readonly name: string;
  readonly signatureHeader: string;
  readonly signatureScheme: WebhookPresetSignatureScheme;
  readonly fields: readonly string[];
}

export const WEBHOOK_PRESETS = [
  {
    id: "linear",
    name: "Linear",
    signatureHeader: "Linear-Signature",
    signatureScheme: "hex-sha256",
    fields: ["action", "type", "team", "project", "priority", "state"],
  },
  {
    id: "sentry",
    name: "Sentry",
    signatureHeader: "Sentry-Hook-Signature",
    signatureScheme: "hex-sha256",
    fields: ["action", "resource", "project", "level", "status"],
  },
  {
    id: "pagerduty",
    name: "PagerDuty",
    signatureHeader: "X-PagerDuty-Signature",
    signatureScheme: "comma-v1-hex-sha256",
    fields: ["event", "service", "urgency", "severity"],
  },
] as const satisfies readonly {
  readonly id: string;
  readonly name: string;
  readonly signatureHeader: string;
  readonly signatureScheme: WebhookPresetSignatureScheme;
  readonly fields: readonly string[];
}[];

export type WebhookPresetId = (typeof WEBHOOK_PRESETS)[number]["id"];

export function webhookPresetById(id: string | null | undefined): WebhookPreset | undefined {
  return WEBHOOK_PRESETS.find((preset) => preset.id === id);
}

/** Reads the single preset id saved in a routine's webhook `where` filter, if any. */
export function webhookPresetFromFilters(
  filters: RoutineEventFilters | undefined,
): WebhookPresetId | null {
  const values = filters?.webhook?.where?.[WEBHOOK_PRESET_FILTER_FIELD];
  if (values?.length !== 1) return null;
  return webhookPresetById(values[0])?.id ?? null;
}

/** Returns `where` with `webhook_preset` set to `preset`, or removed when `preset` is null. */
export function withWebhookPresetFilter(
  where: RoutineEventWhere | undefined,
  preset: WebhookPresetId | null,
): RoutineEventWhere {
  const rest = Object.fromEntries(
    Object.entries(where ?? {}).filter(([key]) => key !== WEBHOOK_PRESET_FILTER_FIELD),
  );
  return preset ? { ...rest, [WEBHOOK_PRESET_FILTER_FIELD]: [preset] } : rest;
}

/** Returns `filters` with `webhook.where.webhook_preset` set to `preset`, or removed when null. */
export function withWebhookPreset(
  filters: RoutineEventFilters,
  preset: WebhookPresetId | null,
): RoutineEventFilters {
  const previous = filters.webhook;
  const where = withWebhookPresetFilter(previous?.where, preset);
  const hasWhere = Object.keys(where).length > 0;
  if (!previous?.contains && !hasWhere) {
    const { webhook: _dropped, ...rest } = filters;
    return rest;
  }
  return {
    ...filters,
    webhook: {
      ...(previous?.contains ? { contains: previous.contains } : {}),
      ...(hasWhere ? { where } : {}),
    },
  };
}

/** Strips `webhook_preset` from webhook filters for display where the preset name is already shown. */
export function webhookFiltersWithoutPreset(filters: RoutineEventFilters): RoutineEventFilters {
  if (!filters.webhook?.where || !webhookPresetFromFilters(filters)) return filters;
  return withWebhookPreset(filters, null);
}
