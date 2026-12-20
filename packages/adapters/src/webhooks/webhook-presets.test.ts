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

function hmacHex(body: string | Uint8Array, secret = SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function headers(entries: Record<string, string>) {
  const map = new Headers(entries);
  return (name: string) => map.get(name) ?? undefined;
}

describe("detectWebhookPreset", () => {
  it("matches each preset header case-insensitively", () => {
    for (const preset of WEBHOOK_PRESETS) {
      const detected = detectWebhookPreset(
        headers({ [preset.signatureHeader.toLowerCase()]: "sig-value" }),
      );
      expect(detected).toEqual({ preset, signature: "sig-value" });
    }
  });

  it("returns null when no preset signature header is present", () => {
    expect(detectWebhookPreset(headers({ authorization: "Bearer token" }))).toBeNull();
  });

  it("reports ambiguity when multiple preset headers appear on one request", () => {
    expect(
      detectWebhookPreset(
        headers({
          "linear-signature": "aaa",
          "sentry-hook-signature": "bbb",
        }),
      ),
    ).toBe("ambiguous");
  });
});

describe("hasValidPresetWebhookSignature", () => {
  const body = JSON.stringify({ action: "create", type: "Issue" });
  const raw = Buffer.from(body);

  it("verifies hex-sha256 presets against raw bytes including non-UTF-8 payloads", () => {
    const linear = webhookPresetById("linear")!;
    const sentry = webhookPresetById("sentry")!;
    const nonUtf8 = Uint8Array.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);

    expect(hasValidPresetWebhookSignature(linear, hmacHex(raw), SECRET, raw)).toBe(true);
    expect(hasValidPresetWebhookSignature(linear, hmacHex(raw).toUpperCase(), SECRET, raw)).toBe(
      true,
    );
    expect(hasValidPresetWebhookSignature(sentry, hmacHex(nonUtf8), SECRET, nonUtf8)).toBe(true);
    expect(
      hasValidPresetWebhookSignature(
        sentry,
        hmacHex(nonUtf8),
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
    const pagerduty = webhookPresetById("pagerduty")!;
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
  it("normalizes Linear payloads and matches where filters", () => {
    const linear = webhookPresetById("linear")!;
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
    const event = webhookPresetRoutineEvent(linear, payload, JSON.stringify(payload));
    const urgentEng = {
      eventFilters: {
        webhook: { where: { action: ["create"], team: ["ENG"], priority: ["1"] } },
      },
    };
    const lowDesign = {
      eventFilters: {
        webhook: { where: { team: ["DES"] } },
      },
    };
    const dottedFallback = {
      eventFilters: {
        webhook: { where: { "data.title": ["checkout"] } },
      },
    };

    expect(event.field?.("type")).toBe("Issue");
    expect(event.field?.("team")).toEqual(["ENG", "Engineering"]);
    expect(event.field?.("project")).toBe("Checkout");
    expect(event.field?.("priority")).toEqual([1, "Urgent"]);
    expect(event.field?.("state")).toBe("Triage");
    expect(webhookPresetEventName(linear, payload)).toBe("linear.Issue.create");
    expect(routinesStartedBy([urgentEng, lowDesign, dottedFallback], "webhook", event)).toEqual([
      urgentEng,
      dottedFallback,
    ]);
  });

  it("normalizes Sentry issue and metric alert payloads", () => {
    const sentry = webhookPresetById("sentry")!;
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
    const issueEvent = webhookPresetRoutineEvent(
      sentry,
      issuePayload,
      JSON.stringify(issuePayload),
      headers({ "sentry-hook-resource": "issue" }),
    );
    expect(issueEvent.field?.("resource")).toBe("issue");
    expect(issueEvent.field?.("project")).toEqual(["web-app", "Web App"]);
    expect(issueEvent.field?.("level")).toBe("error");
    expect(issueEvent.field?.("status")).toBe("unresolved");
    expect(
      webhookPresetEventName(sentry, issuePayload, headers({ "sentry-hook-resource": "issue" })),
    ).toBe("sentry.issue.created");

    const metricPayload = {
      action: "critical",
      resource: "metric_alert",
      data: { metric_alert: { projects: ["api"] } },
    };
    const metricEvent = webhookPresetRoutineEvent(
      sentry,
      metricPayload,
      JSON.stringify(metricPayload),
    );
    expect(metricEvent.field?.("project")).toBe("api");
    expect(metricEvent.field?.("resource")).toBe("metric_alert");
    expect(
      routinesStartedBy(
        [
          {
            eventFilters: { webhook: { where: { resource: ["metric_alert"], project: ["api"] } } },
          },
        ],
        "webhook",
        metricEvent,
      ),
    ).toHaveLength(1);
  });

  it("normalizes PagerDuty v3 incident payloads and falls back to priority summary for severity", () => {
    const pagerduty = webhookPresetById("pagerduty")!;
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
    const event = webhookPresetRoutineEvent(pagerduty, payload, JSON.stringify(payload));
    const p1High = {
      eventFilters: {
        webhook: {
          where: {
            event: ["incident.triggered"],
            service: ["payments-api"],
            urgency: ["high"],
            severity: ["P1"],
          },
        },
      },
    };
    const resolved = {
      eventFilters: { webhook: { where: { event: ["incident.resolved"] } } },
    };

    expect(webhookPresetEventName(pagerduty, payload)).toBe("pagerduty.incident.triggered");
    expect(event.field?.("service")).toEqual(["payments-api", "Payments API"]);
    expect(routinesStartedBy([p1High, resolved], "webhook", event)).toEqual([p1High]);
  });

  it("isolates routines by webhook_preset discriminator and strips it for display", () => {
    const linear = webhookPresetById("linear")!;
    const linearEvent = webhookPresetRoutineEvent(linear, { action: "create" }, "{}");
    const linearRoutine = {
      eventFilters: { webhook: { where: withWebhookPresetFilter({}, "linear") } },
    };
    const pagerdutyRoutine = {
      eventFilters: { webhook: { where: withWebhookPresetFilter({}, "pagerduty") } },
    };
    expect(linearEvent.field?.(WEBHOOK_PRESET_FILTER_FIELD)).toBe("linear");
    expect(routinesStartedBy([linearRoutine, pagerdutyRoutine], "webhook", linearEvent)).toEqual([
      linearRoutine,
    ]);
    expect(webhookPresetFromFilters(linearRoutine.eventFilters)).toBe("linear");
    expect(webhookFiltersWithoutPreset(linearRoutine.eventFilters)).toEqual({});
    const wrongCase = { webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["Linear"] } } };
    const multiValue = {
      webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["linear", "sentry"] } },
    };
    expect(webhookPresetFromFilters(wrongCase)).toBeNull();
    expect(webhookFiltersWithoutPreset(wrongCase)).toEqual(wrongCase);
    expect(webhookFiltersWithoutPreset(multiValue)).toEqual(multiValue);
  });

  it("marks filters edited when switching webhook presets with the same field count", () => {
    const result = buildRoutineEventFilters({
      active: { webhook: true, git: false, email: false, chat: false, watch: false },
      saved: { webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["linear"] } } },
      text: {},
      fields: { webhook: { [WEBHOOK_PRESET_FILTER_FIELD]: ["sentry"] } },
    });
    expect(result).toEqual({
      edited: true,
      filters: { webhook: { where: { [WEBHOOK_PRESET_FILTER_FIELD]: ["sentry"] } } },
    });
  });

  it("leaves missing preset fields undefined", () => {
    const linear = webhookPresetById("linear")!;
    const event = webhookPresetRoutineEvent(linear, {}, "{}");
    expect(event.field?.("team")).toBeUndefined();
    expect(event.field?.("priority")).toBeUndefined();
  });
});
