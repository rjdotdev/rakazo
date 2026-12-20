import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import {
  detectWebhookPreset,
  hasValidPresetWebhookSignature,
  storedRoutinesStartedBy,
  webhookPresetEventName,
  webhookPresetRoutineEvent,
} from "@rakazo/adapters";
import { INBOUND_ROUTINE_MAX } from "@rakazo/core";
import { hasValidBearerToken } from "@rakazo/core/node/secrets-guard";
import { WEBHOOK_PRESET_FILTER_FIELD } from "@rakazo/core/routine-presets";
import { spacePaused } from "@rakazo/db";
import type { Hono } from "hono";
import { readBoundedBytes } from "../http/http-body.js";
import { formatWebhookPrompt } from "../messaging/inbound-delivery.prompt.js";
import { mountGithubWebhookRoute } from "./github-webhook.js";
import type { WebhookDeps, WebhookSecretCache } from "./webhook-inbound.js";
import {
  deliverWebhookEvent,
  findInboundRoutines,
  loadWebhookTarget,
  parseWebhookPayload,
  WEBHOOK_MAX_BODY_BYTES,
  webhookDeliveryResponse,
  webhookMatchText,
  webhookRoutineEvent,
} from "./webhook-inbound.js";
import { hasValidWebhookSignature } from "./webhook-signature.js";

export {
  formatUntrustedDeliveryPayload,
  formatWebhookPrompt,
} from "../messaging/inbound-delivery.prompt.js";
export {
  formatGithubEventPrompt,
  githubEventName,
  hasValidGithubSignature,
} from "./github-webhook.js";
export {
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_SECRET_KIND,
  type WebhookDeps,
  type WebhookEvents,
  type WebhookTarget,
} from "./webhook-inbound.js";

export function mountWebhookHttpRoutes(app: Hono, deps: WebhookDeps) {
  const secretCache: WebhookSecretCache = new Map();

  app.post("/api/v1/bots/:botId/webhook", async (c) => {
    const unauthorized = () => c.json({ error: "Unauthorized" }, 401);

    // Reject oversized bodies before target lookup so size limits do not reveal active bots.
    const bytes = await readBoundedBytes(c.req.raw, WEBHOOK_MAX_BODY_BYTES, undefined, {
      preallocateFromContentLength: false,
    });
    if (bytes === null) {
      return c.json({ error: "Payload too large" }, 413);
    }

    let target: Awaited<ReturnType<typeof loadWebhookTarget>>;
    try {
      target = await loadWebhookTarget(deps, secretCache, c.req.param("botId"));
    } catch (error) {
      if (error instanceof SecretStoreUnavailableError) {
        return c.json({ error: "Service unavailable" }, 503);
      }
      throw error;
    }

    // Same 401 for missing bot, missing secret, and a bad key or signature so bot ids are not enumerable.
    if (!target) return unauthorized();
    // A sender that cannot set a header signs the delivery with the key instead of sending it.
    const signed =
      c.req.header("webhook-signature") !== undefined
        ? {
            id: c.req.header("webhook-id"),
            timestamp: c.req.header("webhook-timestamp"),
            signature: c.req.header("webhook-signature"),
          }
        : {
            id: c.req.header("svix-id"),
            timestamp: c.req.header("svix-timestamp"),
            signature: c.req.header("svix-signature"),
          };
    const readHeader = (name: string) => c.req.header(name);
    const matchedPreset = detectWebhookPreset(readHeader);
    const hasKey = hasValidBearerToken(c.req.header("authorization"), target.expected);
    const verifiedPreset =
      matchedPreset &&
      matchedPreset !== "ambiguous" &&
      hasValidPresetWebhookSignature(
        matchedPreset.preset,
        matchedPreset.signature,
        target.expected,
        bytes,
      )
        ? matchedPreset.preset
        : null;
    if (!hasKey) {
      if (matchedPreset === "ambiguous") return unauthorized();
      const validSignature = matchedPreset
        ? verifiedPreset !== null
        : hasValidWebhookSignature(signed, target.expected, bytes);
      if (!validSignature) return unauthorized();
    }
    const activePreset = verifiedPreset;
    // A paused Space drops deliveries: accepted, so the sender does not retry them later.
    if (await spacePaused(deps.prisma, target.bot.spaceId)) {
      return c.json({ ok: true, ignored: true });
    }
    const raw = new TextDecoder().decode(bytes);

    const candidates = await findInboundRoutines(deps.prisma, target, { webhookEnabled: true });
    if (candidates.length === 0) {
      return c.json({ ok: true, ignored: true });
    }

    const contentType = c.req.header("content-type");
    const payload = parseWebhookPayload(raw, contentType);
    const baseEvent = webhookRoutineEvent(raw, contentType, payload);
    const routineEvent = activePreset
      ? webhookPresetRoutineEvent(activePreset, payload, webhookMatchText(raw, payload), readHeader)
      : {
          get text() {
            return baseEvent.text;
          },
          field: (name: string) =>
            name === WEBHOOK_PRESET_FILTER_FIELD ? undefined : baseEvent.field?.(name),
        };
    // Narrowed before the cap, so routines this delivery does not start never crowd out one it does.
    const webhookRoutines = storedRoutinesStartedBy(
      candidates,
      "webhook",
      routineEvent,
      INBOUND_ROUTINE_MAX,
    );
    if (webhookRoutines.length === 0) {
      return c.json({ ok: true, ignored: true });
    }
    const eventPrompt = activePreset
      ? formatWebhookPrompt(payload, webhookPresetEventName(activePreset, payload, readHeader))
      : formatWebhookPrompt(payload);

    // A payload id often names the resource, not the delivery, so only byte-identical retries collapse.
    // A signed delivery is deduplicated on the raw bytes its signature covers, never on a lossy decode or header.
    const idempotencyKey = activePreset
      ? bytes
      : (hasKey ? undefined : signed.id) ||
        c.req.header("idempotency-key")?.trim() ||
        c.req.header("x-idempotency-key")?.trim() ||
        c.req.header("webhook-id")?.trim() ||
        c.req.header("svix-id")?.trim() ||
        (typeof payload.id === "string" || typeof payload.event_id === "string" ? raw : "") ||
        undefined;

    return webhookDeliveryResponse(
      c,
      deliverWebhookEvent(deps, target, {
        prompt: eventPrompt,
        routines: webhookRoutines,
        source: "webhook",
        idempotencyKey,
        ownerChat: true,
      }),
    );
  });

  mountGithubWebhookRoute(app, deps, secretCache);
}
