import type { SecretStore } from "@rakazo/adapter-kit";
import { containsRandomToken, containsSecret, looksLikeCredential } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readCodeModeActivity } from "@rakazo/db";
import { loadLoginPasswordRedactions } from "../secrets/vault/vault-redaction.js";

type Owner = { spaceId: string; userId: string };
export type ScriptStore = Pick<SecretStore, "load">;

export function scriptSource(prisma: PrismaClient, store: ScriptStore, owner: Owner) {
  let vault: Promise<string[]> | undefined;
  return async (source: string | null) => {
    if (!source || looksLikeCredential(source) || containsRandomToken(source)) return null;
    try {
      vault ??= loadLoginPasswordRedactions(prisma, store, owner, "disclosure");
      return containsSecret(source, await vault) ? null : source;
    } catch {
      return null;
    }
  };
}

export async function visibleCodeModeActivity(
  prisma: PrismaClient,
  store: ScriptStore,
  owner: Owner,
  messageId: string,
  threadId: string,
) {
  const entries = await readCodeModeActivity(prisma, owner, messageId, threadId);
  const disclose = scriptSource(prisma, store, owner);
  return Promise.all(
    entries.map(async (entry) => ({ ...entry, source: await disclose(entry.source) })),
  );
}
