import { SecretStoreUnavailableError, VoiceAccountError } from "@rakazo/adapter-kit";
import { NoVoiceConfigured, voiceCatalogEntry, voiceConnectionName } from "@rakazo/adapters";
import type { Actor, SettingsScope, VoiceStatus } from "@rakazo/contracts";
import { INCLUDED_VOICE } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { findVoiceCredential, findVoiceListener, isDatabaseUnavailable } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { includedVoice } from "./included-voice.js";
import type { VoiceDeps } from "./voice.js";

type VoiceListener = NonNullable<VoiceStatus["listener"]>;

/** The provider chosen to transcribe and what keeps it from doing so; null follows the voice. */
export async function effectiveVoiceListener(
  deps: VoiceDeps,
  actor: Pick<Actor, "userId" | "spaceId">,
  scope?: SettingsScope,
): Promise<VoiceListener | null> {
  const provider = await findVoiceListener(deps.prisma, actor, scope);
  if (!provider) return null;
  if (provider === INCLUDED_VOICE) {
    const included = await bestEffort(
      "check included voice allowance",
      includedVoice(deps, actor, scope),
    );
    return {
      provider,
      name: "Cloud default",
      ...(included?.transcribe ? {} : { problem: "unavailable" as const }),
    };
  }
  const listener = { provider, name: voiceConnectionName(provider) };
  const cred = await findVoiceCredential(deps.prisma, actor, provider, scope);
  if (!cred) return { ...listener, problem: "disconnected" };
  return canTranscribe(cred) ? listener : { ...listener, problem: "transcription_off" };
}

export function canTranscribe(cred: { provider: string; transcriptionEnabled?: boolean }) {
  return (
    Boolean(voiceCatalogEntry(cred.provider)?.transcribe) && cred.transcriptionEnabled !== false
  );
}

/** The provider chosen to transcribe cannot; the message names it, and no other one is tried. */
export class VoiceListenerError extends NoVoiceConfigured {
  constructor(message: string, options?: ErrorOptions) {
    super("transcription");
    this.message = message;
    this.name = "VoiceListenerError";
    this.cause = options?.cause;
  }
}

export function voiceListenerUnavailable({ name, problem }: VoiceListener) {
  const reason =
    problem === "disconnected"
      ? `${name} is not connected, so it can't transcribe.`
      : problem === "transcription_off"
        ? `${name} has transcription turned off.`
        : `${name} can't transcribe right now.`;
  return new VoiceListenerError(`${reason} Choose another provider in Voice settings.`);
}

/** Names the chosen provider in a failure of its account, which could be either provider's. */
export function voiceListenerFailure(name: string, error: unknown): unknown {
  if (!(error instanceof VoiceAccountError)) return error;
  getLogger().warn("voice listener account rejected the request", {
    reason: error.code ?? error.name,
  });
  const message =
    error.code === "VOICE_KEY_REJECTED"
      ? `${name} rejected its key, so it can't transcribe. Reconnect it or choose another provider in Voice settings.`
      : error.code === "VOICE_OUT_OF_CREDIT"
        ? `${name} is out of credit, so it can't transcribe. Add credit or choose another provider in Voice settings.`
        : error.message;
  return new VoiceListenerError(message, { cause: error });
}

/** A saved key that cannot be read is the connection's failure; an outage or a cancel is not. */
export function voiceListenerLoadFailure(
  name: string,
  error: unknown,
  signal?: AbortSignal,
): unknown {
  if (
    error instanceof VoiceAccountError ||
    error instanceof ClientError ||
    error instanceof SecretStoreUnavailableError ||
    signal?.aborted ||
    isDatabaseUnavailable(error)
  )
    return voiceListenerFailure(name, error);
  getLogger().warn("voice listener connection could not be read", {
    reason: error instanceof Error ? error.name : "unknown",
  });
  return new VoiceListenerError(
    `The saved connection to ${name} can't be used, so it can't transcribe. Reconnect it or choose another provider in Voice settings.`,
    { cause: error },
  );
}
