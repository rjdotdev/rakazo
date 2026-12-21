const keyGenerations = new Map<string, number>();
const keyReplacements = new Map<string, number>();

function bumpWebhookKeyGeneration(botId: string): number {
  const next = (keyGenerations.get(botId) ?? 0) + 1;
  keyGenerations.set(botId, next);
  return next;
}

export function webhookKeyGeneration(botId: string): number {
  return keyGenerations.get(botId) ?? 0;
}

export function isWebhookKeyReplacing(botId: string): boolean {
  return (keyReplacements.get(botId) ?? 0) > 0;
}

/** Invalidates in-flight reveals for a bot and blocks new ones until the returned finish runs. */
export function beginWebhookKeyReplace(botId: string): () => void {
  bumpWebhookKeyGeneration(botId);
  keyReplacements.set(botId, (keyReplacements.get(botId) ?? 0) + 1);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const remaining = (keyReplacements.get(botId) ?? 1) - 1;
    if (remaining <= 0) keyReplacements.delete(botId);
    else keyReplacements.set(botId, remaining);
    bumpWebhookKeyGeneration(botId);
  };
}
