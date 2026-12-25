import { t } from "@lingui/core/macro";
import type { VoiceCredential, VoiceStatus } from "@rakazo/contracts";
import { activeVoiceProvider, INCLUDED_VOICE } from "@rakazo/contracts";
import { modelBillingFailure } from "@rakazo/core";

/** Never send raw provider diagnostics to speech synthesis. */
export function callFailureSpeech(error: string | null | undefined) {
  switch (modelBillingFailure(error)) {
    case "primary":
      return t`The model couldn't answer. Check your model credits or switch models.`;
    case "backup":
      return t`The backup model couldn't answer. Check its credits or switch models.`;
    default:
      return t`Something went wrong. Try again.`;
  }
}

export function cloudDefaultLabel() {
  return t`Cloud default`;
}

export function includedVoiceOption(status: VoiceStatus | null) {
  return status?.included ? [{ value: INCLUDED_VOICE, label: cloudDefaultLabel() }] : [];
}

export const SAME_AS_VOICE = "same-as-voice";

function voiceListenerName(listener: NonNullable<VoiceStatus["listener"]>) {
  return listener.provider === INCLUDED_VOICE ? cloudDefaultLabel() : listener.name;
}

/** The providers that can transcribe; empty when there is no choice to make. */
export function voiceListenerOptions(status: VoiceStatus | null, credentials: VoiceCredential[]) {
  // A server that predates the choice does not report it.
  if (!status || status.listener === undefined) return [];
  const { listener } = status;
  const options = [
    ...credentials
      .filter((entry) => entry.transcribe)
      .map((entry) => ({ value: entry.provider, label: entry.providerName ?? entry.provider })),
    ...includedVoiceOption(status),
  ];
  if (!listener && options.every(({ value }) => value === activeVoiceProvider(status))) return [];
  if (listener && !options.some(({ value }) => value === listener.provider)) {
    const name = voiceListenerName(listener);
    options.push({
      value: listener.provider,
      label: listener.problem === "disconnected" ? t`${name} (Not connected)` : name,
    });
  }
  return [{ value: SAME_AS_VOICE, label: t`Same as voice` }, ...options];
}

/** Why recordings are refused, or undefined when the chosen provider can transcribe. */
export function voiceListenerProblem(status: VoiceStatus | null): string | undefined {
  const listener = status?.listener;
  if (!listener?.problem) return undefined;
  const name = voiceListenerName(listener);
  switch (listener.problem) {
    case "disconnected":
      return t`${name} isn't connected, so nothing is transcribed. Reconnect it or choose another provider.`;
    case "transcription_off":
      return t`${name} has transcription turned off, so nothing is transcribed. Turn it on or choose another provider.`;
    case "unavailable":
      return t`${name} can't transcribe right now. Choose another provider.`;
  }
}

export function liveBackupDisclosure() {
  return t`If the main voice service can’t connect, this backup receives your audio and call context. You can decline and still call.`;
}
