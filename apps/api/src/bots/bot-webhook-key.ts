import { ORPCError } from "@orpc/server";
import { storeBotWebhookKey } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { botInboundPath } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { RouterContext } from "../routes/context.js";

/** Replaces the bot's webhook key with a new one, or with the secret a sender issued. */
export async function replaceWebhookKey(
  { deps, repos }: Pick<RouterContext, "deps" | "repos">,
  context: { actor: Actor; signal?: AbortSignal },
  botId: string,
  operationId: "bots.rotateWebhookSecret" | "bots.setWebhookSecret",
  secret?: string,
) {
  const bot = await repos.getBot(context.actor, botId);
  // Webhook runs act as the bot's creator, so only the creator can replace its secret.
  if (bot.userId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
  const plaintext = await storeBotWebhookKey(
    { prisma: deps.prisma, secretStore: deps.secrets },
    bot,
    {
      operationId,
      traceId: operationId,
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
