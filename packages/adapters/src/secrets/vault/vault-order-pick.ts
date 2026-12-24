import type { SecretStore } from "@rakazo/adapter-kit";
import type { OrderPick } from "@rakazo/contracts";
import { BotSecretAuth } from "@rakazo/contracts";
import { ClientError, orderItemDetail } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { listVaultItems } from "./vault-items.js";

/**
 * The card and address a person picked on a payment card, from their own items this run's bot may
 * use. A card saved again since they were shown it is refused, as it may be another card now.
 */
export async function lookUpOrderPick(
  prisma: PrismaClient,
  secretStore: Pick<SecretStore, "load">,
  actor: { userId: string; spaceId: string },
  { runId }: { runId: string },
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
  return {
    ...(pick.card && { card: await find("card", pick.card.name, pick.card.savedAt) }),
    ...(pick.shipTo && { shipTo: await find("contact", pick.shipTo) }),
  };
}
