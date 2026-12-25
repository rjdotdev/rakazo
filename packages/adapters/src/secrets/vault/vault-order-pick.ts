import type { SecretStore } from "@rakazo/adapter-kit";
import type { OrderPick } from "@rakazo/contracts";
import { BotSecretAuth } from "@rakazo/contracts";
import { ClientError, orderItemDetail } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { vaultCardUseOf } from "./vault-card-use.js";
import { listVaultItems } from "./vault-items.js";
import { missingCardFields } from "./vault-login-fill.js";

/**
 * The card and address a person picked on a payment card, from their own items this run's bot may
 * use. A card saved again since they were shown it is refused, as it may be another card now, and so
 * is one without a field the payment types, before anything is approved.
 */
export async function lookUpOrderPick(
  prisma: PrismaClient,
  secretStore: Pick<SecretStore, "load">,
  actor: { userId: string; spaceId: string },
  { runId, messageId }: { runId: string; messageId: string },
  pick: OrderPick,
) {
  const run = await prisma.run.findFirst({
    where: { id: runId, spaceId: actor.spaceId, userId: actor.userId },
    select: { botId: true },
  });
  const find = async (type: "card" | "contact", name: string, savedAt?: string) => {
    const [item] = run
      ? await listVaultItems(prisma, secretStore, { ...actor, botId: run.botId }, name)
      : [];
    const updatedAt = item?.updatedAt.toISOString() ?? "";
    if (
      !item ||
      BotSecretAuth.safeParse(item.auth).data?.type !== type ||
      !orderItemDetail(type, item.preview) ||
      (savedAt !== undefined && updatedAt !== savedAt)
    )
      throw new ClientError(
        "BAD_REQUEST",
        "This saved item was changed or can't be used here. Pick another.",
      );
    return { name, title: item.title, savedAt: updatedAt };
  };
  const card = pick.card && (await find("card", pick.card.name, pick.card.savedAt));
  if (card && run) {
    const { actions, cardApproval } = await waitingPayment(prisma, runId, messageId);
    const site = vaultCardUseOf(cardApproval)?.site;
    const scope = { ...actor, botId: run.botId };
    const missing = site
      ? await missingCardFields({ prisma, secretStore, scope, ...card, site }, actions)
      : [];
    if (missing.length) {
      const fields = missing.map(({ field }) =>
        field === "cvc" ? "security code" : "billing postal code",
      );
      throw new ClientError(
        "BAD_REQUEST",
        `This card has no ${fields.join(" or ")} this bot can use, and this checkout asks for it. Pick another, or add it in the Vault.`,
      );
    }
  }
  return {
    ...(card && { card }),
    ...(pick.shipTo && { shipTo: await find("contact", pick.shipTo) }),
  };
}

/** The request the payment card on this message asks about. */
async function waitingPayment(prisma: PrismaClient, runId: string, messageId: string) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, runId },
    select: { id: true, blocks: true },
  });
  const ask = message && storedMessageBlocks(message).find((block) => block.kind === "ask");
  const effect =
    ask?.approvalEffectId &&
    (await prisma.externalEffect.findFirst({
      where: { id: ask.approvalEffectId, runId },
      select: { request: true },
    }));
  return (effect ? effect.request : {}) as Record<string, unknown>;
}
