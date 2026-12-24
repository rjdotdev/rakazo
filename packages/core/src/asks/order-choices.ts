import type {
  AskOrder,
  AskReceipt,
  BotSecretMetadata,
  OrderPick,
  VaultPreview,
} from "@rakazo/contracts";
import { cardExpired, cardTitle, orderAnswer } from "@rakazo/contracts";

export type OrderChoice = { name: string; label: string; savedAt: string };

/** What tells a saved card or address apart, or nothing when no order can use it. */
export function orderItemDetail(
  type: "card" | "contact",
  preview: VaultPreview | undefined,
  now = new Date(),
): string | undefined {
  const { card, contact } = preview ?? {};
  if (type === "card") return card && !cardExpired(card, now) ? cardTitle(card) : undefined;
  return contact?.line1
    ? [contact.line1, contact.line2, contact.city].filter(Boolean).join(", ")
    : undefined;
}

/** The saved cards or addresses a payment card offers: those its bot may use, as it could pay with. */
export function orderChoices(
  items: readonly BotSecretMetadata[],
  type: "card" | "contact",
  botId: string,
  now?: Date,
): OrderChoice[] {
  return items.flatMap(({ name, title, updatedAt, auth, policy, allBots, botIds, preview }) => {
    if (auth?.type !== type || policy === "off") return [];
    if (allBots === false && !botIds?.includes(botId)) return [];
    const detail = orderItemDetail(type, preview, now);
    if (!detail) return [];
    return [{ name, label: title === detail ? title : `${title} · ${detail}`, savedAt: updatedAt }];
  });
}

/** The menu for a row: what may be picked, and always what is chosen now, such as an expired card. */
export function withCurrentChoice(
  choices: readonly OrderChoice[],
  current: { name: string; title: string },
): readonly OrderChoice[] {
  return choices.some((choice) => choice.name === current.name)
    ? choices
    : [{ name: current.name, label: current.title, savedAt: "" }, ...choices];
}

export type PickedOrder = { card?: OrderChoice; shipTo?: OrderChoice };

/** The answer for what was picked, or nothing when the order is as the bot asked it. */
export function pickedOrderAnswer(order: AskOrder, picked: PickedOrder): string | undefined {
  const pick: OrderPick = {
    ...(picked.card &&
      picked.card.name !== order.card?.name && {
        card: { name: picked.card.name, savedAt: picked.card.savedAt },
      }),
    ...(picked.shipTo &&
      picked.shipTo.name !== order.shipTo?.name && { shipTo: picked.shipTo.name }),
  };
  return pick.card || pick.shipTo ? orderAnswer(pick) : undefined;
}

/** What the pay button charges, when the page says so in one clear amount. */
export function payAmount(receipt: AskReceipt | undefined): string {
  return receipt?.amount && receipt.amount !== "?" ? receipt.amount : "";
}
