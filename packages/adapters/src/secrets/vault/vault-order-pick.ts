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
 * use. The card that would pay, picked or named by the bot, is refused before anything is approved
 * when it was saved again since, as it may be another card now, or lacks a field the payment types.
 * Another address pays nothing, so then only a picked card is looked at.
 */
export async function lookUpOrderPick(
  prisma: PrismaClient,
  secretStore: Pick<SecretStore, "load">,
  actor: { userId: string; spaceId: string },
  { runId, messageId }: { runId: string; messageId: string },
  pick: OrderPick | undefined,
) {
  const { actions, cardApproval } = await waitingPayment(prisma, runId, messageId);
  const named = vaultCardUseOf(cardApproval);
  const run =
    (pick || named) &&
    (await prisma.run.findFirst({
      where: { id: runId, spaceId: actor.spaceId, userId: actor.userId },
      select: { botId: true },
    }));
  if (!run) return undefined;
  const scope = { ...actor, botId: run.botId };
  const find = async (type: "card" | "contact", name: string) => {
    const [item] = await listVaultItems(prisma, secretStore, scope, name);
    // The card the bot named was usable when it asked; only a choice of the person's must be one.
    if (
      !item ||
      BotSecretAuth.safeParse(item.auth).data?.type !== type ||
      (pick && !orderItemDetail(type, item.preview))
    )
      throw new ClientError(
        "BAD_REQUEST",
        type === "card"
          ? "This saved card can't be used here anymore. Pick another or cancel."
          : "This saved address can't be used here anymore. Pick another or cancel.",
      );
    return { name, title: item.title, savedAt: item.updatedAt.toISOString() };
  };
  const wanted = pick ? pick.card : named && { name: named.card, savedAt: named.savedAt };
  const card = wanted && (await find("card", wanted.name));
  if (card && card.savedAt !== wanted.savedAt)
    throw new ClientError("BAD_REQUEST", "This saved card was changed. Check it before you pay.");
  if (card && named) {
    const missing = await missingCardFields(
      { prisma, secretStore, scope, ...card, site: named.site },
      actions,
    );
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
  return (
    pick && {
      ...(card && { card }),
      ...(pick.shipTo && { shipTo: await find("contact", pick.shipTo) }),
    }
  );
}

/** The request the payment card on this message still asks about. */
async function waitingPayment(prisma: PrismaClient, runId: string, messageId: string) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, runId },
    select: { id: true, blocks: true },
  });
  const ask = message && storedMessageBlocks(message).find((block) => block.kind === "ask");
  const effect =
    ask?.approvalEffectId &&
    (await prisma.externalEffect.findFirst({
      where: { id: ask.approvalEffectId, runId, kind: "browser_act", status: "intended" },
      select: { request: true },
    }));
  return (effect ? effect.request : {}) as Record<string, unknown>;
}
