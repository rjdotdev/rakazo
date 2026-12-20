type WebhookPresetSignatureScheme = "hex-sha256" | "comma-v1-hex-sha256";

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
