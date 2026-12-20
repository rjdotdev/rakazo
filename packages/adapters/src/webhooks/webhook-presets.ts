import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventFieldValue, RoutineEvent } from "@rakazo/core";
import { isRecord, jsonEventField } from "@rakazo/core";
import type { WebhookPreset, WebhookPresetId } from "@rakazo/core/routine-presets";
import { WEBHOOK_PRESET_FILTER_FIELD, WEBHOOK_PRESETS } from "@rakazo/core/routine-presets";

const SHA256_BYTE_LENGTH = 32;
const SHA256_HEX_LENGTH = SHA256_BYTE_LENGTH * 2;
const PAGERDUTY_SIGNATURE_PREFIX = "v1=";

type HeaderReader = (name: string) => string | undefined;
type PresetFields = Record<string, EventFieldValue | EventFieldValue[] | undefined>;

function decodeHexSha256(value: string): Buffer | null {
  if (value.length !== SHA256_HEX_LENGTH) return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code >= 0x30 && code <= 0x39;
    const lower = code >= 0x61 && code <= 0x66;
    const upper = code >= 0x41 && code <= 0x46;
    if (!digit && !lower && !upper) return null;
  }
  const bytes = Buffer.from(value, "hex");
  return bytes.byteLength === SHA256_BYTE_LENGTH ? bytes : null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function uniqueValues(
  values: ReadonlyArray<EventFieldValue | undefined>,
): EventFieldValue | EventFieldValue[] | undefined {
  const unique = [
    ...new Set(values.filter((value): value is EventFieldValue => value !== undefined)),
  ];
  if (unique.length === 0) return undefined;
  return unique.length === 1 ? unique[0] : unique;
}

function projectValues(value: unknown): Array<EventFieldValue | undefined> {
  const entry = record(value);
  if (entry) return [nonEmptyText(entry.slug), nonEmptyText(entry.name)];
  return [nonEmptyText(value) ?? finiteNumber(value)];
}

const PRESET_FIELD_EXTRACTORS: Record<
  WebhookPresetId,
  (payload: Record<string, unknown>, getHeader?: HeaderReader) => PresetFields
> = {
  linear: (payload) => {
    const data = record(payload.data);
    const team = record(data?.team);
    return {
      action: nonEmptyText(payload.action),
      type: nonEmptyText(payload.type),
      team: uniqueValues([nonEmptyText(team?.key), nonEmptyText(team?.name)]),
      project: nonEmptyText(record(data?.project)?.name),
      priority: uniqueValues([finiteNumber(data?.priority), nonEmptyText(data?.priorityLabel)]),
      state: nonEmptyText(record(data?.state)?.name),
    };
  },
  sentry: (payload, getHeader) => {
    const data = record(payload.data);
    const issue = record(data?.issue);
    const event = record(data?.event);
    const metricAlert = record(data?.metric_alert);
    const metricProjects = Array.isArray(metricAlert?.projects)
      ? metricAlert.projects.map(nonEmptyText)
      : [];
    return {
      action: nonEmptyText(payload.action),
      resource: nonEmptyText(getHeader?.("sentry-hook-resource")) ?? nonEmptyText(payload.resource),
      project: uniqueValues([
        ...projectValues(issue?.project),
        ...projectValues(event?.project),
        ...projectValues(payload.project),
        nonEmptyText(payload.project_slug),
        ...metricProjects,
      ]),
      level:
        nonEmptyText(issue?.level) ?? nonEmptyText(event?.level) ?? nonEmptyText(payload.level),
      status: nonEmptyText(issue?.status) ?? nonEmptyText(payload.status),
    };
  },
  pagerduty: (payload) => {
    const event = record(payload.event);
    const data = record(event?.data) ?? record(payload.data);
    const service = record(data?.service);
    return {
      event: nonEmptyText(event?.event_type) ?? nonEmptyText(payload.event_type),
      service: uniqueValues([nonEmptyText(service?.summary), nonEmptyText(service?.name)]),
      urgency: nonEmptyText(data?.urgency),
      severity: nonEmptyText(data?.severity) ?? nonEmptyText(record(data?.priority)?.summary),
    };
  },
};

/**
 * Matches a request carrying a preset signature header. Multiple distinct preset headers are
 * reported as ambiguous so callers reject them instead of guessing which normalizer to run.
 */
export function detectWebhookPreset(
  getHeader: HeaderReader,
): { preset: WebhookPreset; signature: string } | "ambiguous" | null {
  let matched: { preset: WebhookPreset; signature: string } | null = null;
  for (const preset of WEBHOOK_PRESETS) {
    const signature = getHeader(preset.signatureHeader);
    if (signature === undefined) continue;
    if (matched) return "ambiguous";
    matched = { preset, signature };
  }
  return matched;
}

/** Verifies a preset HMAC-SHA256 signature against the exact raw request bytes. */
export function hasValidPresetWebhookSignature(
  preset: WebhookPreset,
  signature: string | undefined,
  secret: string,
  raw: Uint8Array,
): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (preset.signatureScheme === "hex-sha256") {
    const candidate = decodeHexSha256(signature);
    return candidate !== null && timingSafeEqual(candidate, expected);
  }
  let valid = false;
  for (const rawEntry of signature.split(",")) {
    const entry = rawEntry.trim();
    if (!entry.startsWith(PAGERDUTY_SIGNATURE_PREFIX)) continue;
    const candidate = decodeHexSha256(entry.slice(PAGERDUTY_SIGNATURE_PREFIX.length));
    // Every listed signature is checked so timing does not reveal which entry matched.
    if (candidate !== null && timingSafeEqual(candidate, expected)) {
      valid = true;
    }
  }
  return valid;
}

export function webhookPresetEventName(
  preset: WebhookPreset,
  payload: Record<string, unknown>,
  getHeader?: HeaderReader,
): string {
  const fields = PRESET_FIELD_EXTRACTORS[preset.id](payload, getHeader);
  if (preset.id === "pagerduty") {
    return [preset.id, nonEmptyText(fields.event)].filter(Boolean).join(".");
  }
  const kind = preset.id === "linear" ? nonEmptyText(fields.type) : nonEmptyText(fields.resource);
  return [preset.id, kind, nonEmptyText(fields.action)].filter(Boolean).join(".");
}

/**
 * Normalizes a verified preset webhook payload into a `RoutineEvent` while falling back to
 * dotted JSON field lookups for any custom field paths a generic webhook routine filters on.
 */
export function webhookPresetRoutineEvent(
  preset: WebhookPreset,
  payload: Record<string, unknown>,
  eventText: string,
  getHeader?: HeaderReader,
): RoutineEvent {
  const fields: PresetFields = {
    ...PRESET_FIELD_EXTRACTORS[preset.id](payload, getHeader),
    [WEBHOOK_PRESET_FILTER_FIELD]: preset.id,
  };
  return {
    text: eventText,
    field: (name) =>
      Object.hasOwn(fields, name) && fields[name] !== undefined
        ? fields[name]
        : jsonEventField(payload, name),
  };
}
