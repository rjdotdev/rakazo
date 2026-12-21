import { ORPCError } from "@orpc/server";
import { storeBotWebhookKey } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { botInboundPath } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { createRepos } from "@rakazo/db";
import type { RouterDeps } from "../router.js";

/** Replaces a bot's shared webhook key; only its creator can issue or replace it. */
export async function replaceWebhookSecret(
  deps: RouterDeps,
  repos: ReturnType<typeof createRepos>,
  context: { actor: Actor; signal?: AbortSignal },
  targetBotId: string,
  operation: "bots.rotateWebhookSecret" | "bots.setWebhookSecret",
  secret?: string,
) {
  const bot = await repos.getBot(context.actor, targetBotId);
  if (bot.userId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
  const plaintext = await storeBotWebhookKey(
    { prisma: deps.prisma, secretStore: deps.secrets },
    bot,
    {
      operationId: operation,
      traceId: operation,
      spaceId: context.actor.spaceId,
      userId: context.actor.userId,
      signal: context.signal ?? new AbortController().signal,
    },
    { replace: true, secret },
  );
  if (!plaintext) throw new ClientError("NOT_FOUND", "Not Found");
  return {
    secret: plaintext,
    path: botInboundPath(bot.id, "webhook"),
    webhookConfigured: true as const,
  };
}
