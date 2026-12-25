import type { Actor, RpcInput, SettingsScope } from "@rakazo/contracts";
import { INCLUDED_VOICE } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  findDefaultVoiceCredential,
  findVoiceCredential,
  lockSpaceSettings,
  newestVoiceCredentialOrder,
  Prisma,
  saveVoiceListener,
  selectVoicePreference,
  voicePreferenceTarget,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { includedVoice } from "./included-voice.js";
import type { VoiceDeps } from "./voice.js";
import { effectiveVoiceStatus, toVoiceStatus } from "./voice.js";
import { canTranscribe, effectiveVoiceListener } from "./voice-listener.js";

export async function selectVoice(
  deps: VoiceDeps,
  actor: Actor,
  input: RpcInput<"voice/setVoice">,
) {
  if ("listener" in input) {
    await selectVoiceListener(deps, actor, input.listener, input.scope);
    return effectiveVoiceStatus(deps, actor, input.scope);
  }
  const allowance = input.scope === "account" ? includedVoice(deps, actor, input.scope) : undefined;
  const included =
    "useIncluded" in input
      ? await allowance
      : await bestEffort("check included voice allowance", allowance);
  if ("useIncluded" in input && !included?.synthesize) {
    throw new ClientError("BAD_REQUEST", "Included voice is unavailable.");
  }
  const selected = await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        await lockSpaceSettings(tx, actor);
        if ("useIncluded" in input) {
          await tx.userVoicePreference.updateMany({
            where: { userId: actor.userId, isDefault: true },
            data: { isDefault: false },
          });
          return null;
        }
        const target = await voicePreferenceTarget(tx, actor, input.scope);
        const found = input.provider
          ? await tx.userVoiceCredential.findFirst({
              where: { userId: actor.userId, provider: input.provider },
              orderBy: newestVoiceCredentialOrder,
            })
          : await findDefaultVoiceCredential(tx, actor, target.scope);
        if (!found) {
          throw new ClientError("BAD_REQUEST", "Connect a voice provider first.");
        }
        // Picking a voice also makes its provider the one speak/transcribe use.
        const saved = await selectVoicePreference(tx, target, found.id, input.voiceId);
        return {
          provider: found.provider,
          transcriptionEnabled: found.transcriptionEnabled,
          voiceId: input.voiceId,
          realtimeModel: saved.realtimeModel,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
  return toVoiceStatus(selected, included, await effectiveVoiceListener(deps, actor, input.scope));
}

/** Saves the provider that transcribes in the copy; null goes back to the voice's provider. */
async function selectVoiceListener(
  deps: VoiceDeps,
  actor: Actor,
  provider: string | null,
  scope?: SettingsScope,
) {
  if (provider === INCLUDED_VOICE && !(await includedVoice(deps, actor, scope))?.transcribe) {
    throw new ClientError("BAD_REQUEST", "Included voice is unavailable.");
  }
  await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        await lockSpaceSettings(tx, actor);
        const target = await voicePreferenceTarget(tx, actor, scope);
        if (provider && provider !== INCLUDED_VOICE) {
          const cred = await findVoiceCredential(tx, actor, provider, target.scope);
          if (!cred || !canTranscribe(cred)) {
            throw new ClientError(
              "BAD_REQUEST",
              "Choose a connected voice provider that can transcribe.",
            );
          }
        }
        if (!(await saveVoiceListener(tx, target, provider))) {
          throw new ClientError(
            "CONFLICT",
            "This space no longer has its own voice settings. Reopen settings and try again.",
          );
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
}
