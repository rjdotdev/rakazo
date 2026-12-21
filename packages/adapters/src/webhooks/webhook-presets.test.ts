import { createHmac } from "node:crypto";
import { routinesStartedBy } from "@rakazo/core";
import {
  buildRoutineEventFilters,
  WEBHOOK_PRESET_FILTER_FIELD,
  WEBHOOK_PRESETS,
  webhookFiltersWithoutPreset,
  webhookPresetById,
  webhookPresetFromFilters,
  withWebhookPresetFilter,
} from "@rakazo/core/routine-presets";
import { describe, expect, it } from "vitest";
import {
  detectWebhookPreset,
  hasValidPresetWebhookSignature,
  webhookPresetEventName,
  webhookPresetRoutineEvent,
} from "./webhook-presets.js";

const SECRET = "preset-test-secret-32chars-long!!";
const linear = webhookPresetById("linear")!;
const sentry = webhookPresetById("sentry")!;
const pagerduty = webhookPresetById("pagerduty")!;

const hmacHex = (body: string | Uint8Array, secret = SECRET) =>
  createHmac("sha256", secret).update(body).digest("hex");

function headers(entries: Record<string, string>) {
  const map = new Headers(entries);
  return (name: string) => map.get(name) ?? undefined;
}

const presetEvent = (
  preset: typeof linear,
  payload: Record<string, unknown>,
  entries: Record<string, string> = {},
) => webhookPresetRoutineEvent(preset, payload, JSON.stringify(payload), headers(entries));

const whereRoutine = (where: Record<string, string[]>) => ({
  eventFilters: { webhook: { where } },
});

describe("detectWebhookPreset", () => {
  it("matches each preset header case-insensitively", () => {
    for (const preset of WEBHOOK_PRESETS) {
      expect(
        detectWebhookPreset(headers({ [preset.signatureHeader.toLowerCase()]: "sig-value" })),
      ).toEqual({ preset, signature: "sig-value" });
    }
  });

  it("returns null without preset headers and flags multiple headers as ambiguous", () => {
    expect(detectWebhookPreset(headers({ authorization: "Bearer token" }))).toBeNull();
    expect(
      detectWebhookPreset(headers({ "linear-signature": "aaa", "sentry-hook-signature": "bbb" })),
    ).toBe("ambiguous");
  });
});

describe("hasValidPresetWebhookSignature", () => {
  const body = JSON.stringify({ action: "create", type: "Issue" });
  const raw = Buffer.from(body);

  it("verifies hex-sha256 presets against raw bytes including non-UTF-8 payloads", () => {
    const nonUtf8 = Uint8Array.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
    const valid = hmacHex(raw);
    const nonUtf8Sig = hmacHex(nonUtf8);

    expect(hasValidPresetWebhookSignature(linear, valid, SECRET, raw)).toBe(true);
    expect(hasValidPresetWebhookSignature(linear, valid.toUpperCase(), SECRET, raw)).toBe(true);
    expect(hasValidPresetWebhookSignature(sentry, nonUtf8Sig, SECRET, nonUtf8)).toBe(true);
    expect(
      hasValidPresetWebhookSignature(
        sentry,
        nonUtf8Sig,
        SECRET,
        Buffer.from(new TextDecoder().decode(nonUtf8)),
      ),
    ).toBe(false);
    expect(hasValidPresetWebhookSignature(linear, hmacHex(raw, "other-secret"), SECRET, raw)).toBe(
      false,
    );
    expect(hasValidPresetWebhookSignature(linear, hmacHex(`${body}\n`), SECRET, raw)).toBe(false);
  });

  it("verifies PagerDuty comma-separated v1 signatures and skips unknown versions", () => {
    const valid = `v1=${hmacHex(raw)}`;
    const old = `v1=${hmacHex(raw, "old-secret")}`;

    expect(hasValidPresetWebhookSignature(pagerduty, valid, SECRET, raw)).toBe(true);
    expect(hasValidPresetWebhookSignature(pagerduty, `${old}, ${valid}`, SECRET, raw)).toBe(true);
    expect(
      hasValidPresetWebhookSignature(pagerduty, `v2=${"0".repeat(64)},${valid}`, SECRET, raw),
    ).toBe(true);
    expect(hasValidPresetWebhookSignature(pagerduty, `v2=${hmacHex(raw)}`, SECRET, raw)).toBe(
      false,
    );
    expect(hasValidPresetWebhookSignature(pagerduty, old, SECRET, raw)).toBe(false);
  });

  it.each([undefined, "", "not-hex", "a".repeat(63), "a".repeat(65), "g".repeat(64)])(
    "rejects missing or malformed signatures without throwing: %s",
    (signature) => {
      for (const preset of WEBHOOK_PRESETS) {
        expect(hasValidPresetWebhookSignature(preset, signature, SECRET, raw)).toBe(false);
      }
    },
  );
});

describe("webhookPresetRoutineEvent and filtering", () => {
  it("normalizes Linear payloads, supports dotted fallback, and leaves missing fields undefined", () => {
    const payload = {
      action: "create",
      type: "Issue",
      data: {
        title: "Checkout crash",
        priority: 1,
        priorityLabel: "Urgent",
        team: { key: "ENG", name: "Engineering" },
        project: { name: "Checkout" },
        state: { name: "Triage" },
      },
    };
    const event = presetEvent(linear, payload);
    const urgentEng = whereRoutine({ action: ["create"], team: ["ENG"], priority: ["1"] });
    const lowDesign = whereRoutine({ team: ["DES"] });
    const dottedFallback = whereRoutine({ "data.title": ["checkout"] });

    expect(webhookPresetEventName(linear, payload)).toBe("linear.Issue.create");
    expect([
      event.field?.("type"),
      event.field?.("team"),
      event.field?.("project"),
      event.field?.("priority"),
      event.field?.("state"),
    ]).toEqual(["Issue", ["ENG", "Engineering"], "Checkout", [1, "Urgent"], "Triage"]);
    expect(routinesStartedBy([urgentEng, lowDesign, dottedFallback], "webhook", event)).toEqual([
      urgentEng,
      dottedFallback,
    ]);

    const empty = presetEvent(linear, {});
    expect(empty.field?.("team")).toBeUndefined();
    expect(empty.field?.("priority")).toBeUndefined();
  });

  it("normalizes Sentry issue and metric alert payloads", () => {
    const issuePayload = {
      action: "created",
      data: {
        issue: {
          level: "error",
          status: "unresolved",
          project: { slug: "web-app", name: "Web App" },
        },
      },
    };
    const issueHeaders = { "sentry-hook-resource": "issue" };
    const issueEvent = presetEvent(sentry, issuePayload, issueHeaders);
    expect(webhookPresetEventName(sentry, issuePayload, headers(issueHeaders))).toBe(
      "sentry.issue.created",
    );
    expect([
      issueEvent.field?.("resource"),
      issueEvent.field?.("project"),
      issueEvent.field?.("level"),
      issueEvent.field?.("status"),
    ]).toEqual(["issue", ["web-app", "Web App"], "error", "unresolved"]);

    const metricEvent = presetEvent(sentry, {
      action: "critical",
      resource: "metric_alert",
      data: { metric_alert: { projects: ["api"] } },
    });
    expect([metricEvent.field?.("project"), metricEvent.field?.("resource")]).toEqual([
      "api",
      "metric_alert",
    ]);
    expect(
      routinesStartedBy(
        [whereRoutine({ resource: ["metric_alert"], project: ["api"] })],
        "webhook",
        metricEvent,
      ),
    ).toHaveLength(1);
  });

  it("normalizes PagerDuty v3 incident payloads and falls back to priority summary for severity", () => {
    const payload = {
      event: {
        event_type: "incident.triggered",
        data: {
          urgency: "high",
          priority: { summary: "P1" },
          service: { summary: "payments-api", name: "Payments API" },
        },
      },
    };
    const event = presetEvent(pagerduty, payload);
    const p1High = whereRoutine({
      event: ["incident.triggered"],
      service: ["payments-api"],
      urgency: ["high"],
      severity: ["P1"],
    });
    const resolved = whereRoutine({ event: ["incident.resolved"] });

    expect(webhookPresetEventName(pagerduty, payload)).toBe("pagerduty.incident.triggered");
    expect(event.field?.("service")).toEqual(["payments-api", "Payments API"]);
    expect(routinesStartedBy([p1High, resolved], "webhook", event)).toEqual([p1High]);
  });

  it("isolates routines by webhook_preset, strips only valid presets for display, and detects same-count edits", () => {
    const linearEvent = presetEvent(linear, { action: "create" });
    const linearRoutine = whereRoutine(withWebhookPresetFilter({}, "linear"));
    const pagerdutyRoutine = whereRoutine(withWebhookPresetFilter({}, "pagerduty"));
    expect(linearEvent.field?.(WEBHOOK_PRESET_FILTER_FIELD)).toBe("linear");
    expect(routinesStartedBy([linearRoutine, pagerdutyRoutine], "webhook", linearEvent)).toEqual([
      linearRoutine,
    ]);
    expect(webhookPresetFromFilters(linearRoutine.eventFilters)).toBe("linear");
    expect(webhookFiltersWithoutPreset(linearRoutine.eventFilters)).toEqual({});

    const wrongCase = whereRoutine({ [WEBHOOK_PRESET_FILTER_FIELD]: ["Linear"] }).eventFilters;
    const multiValue = whereRoutine({
      [WEBHOOK_PRESET_FILTER_FIELD]: ["linear", "sentry"],
    }).eventFilters;
    expect(webhookPresetFromFilters(wrongCase)).toBeNull();
    expect(webhookFiltersWithoutPreset(wrongCase)).toEqual(wrongCase);
    expect(webhookFiltersWithoutPreset(multiValue)).toEqual(multiValue);

    expect(
      buildRoutineEventFilters({
        active: { webhook: true, git: false, email: false, chat: false, watch: false },
        saved: { webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["linear"] } } },
        text: {},
        fields: { webhook: { [WEBHOOK_PRESET_FILTER_FIELD]: ["sentry"] } },
      }),
    ).toEqual({
      edited: true,
      filters: { webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["sentry"] } } },
    });
  });
});
