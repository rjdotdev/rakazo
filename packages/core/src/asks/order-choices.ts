import type { AskOrder, BotSecretMetadata, OrderPick, VaultPreview } from "@rakazo/contracts";
import { cardExpired, cardTitle } from "@rakazo/contracts";

type OrderChoice = { name: string; label: string; savedAt: string };

/**
 * The title of a card payment as the message holds it, for apps that don't draw the order: it names
 * the saved card, and both sites when the card is typed into another site's frame.
 */
export function cardPaymentTitle({
  site,
  cardSite,
  card,
}: Pick<AskOrder, "site" | "cardSite"> & { card: { title: string } }): string {
  return `Pay with ${card.title} on ${cardSite ? `${site} through ${cardSite}` : site}?`;
}

/** What tells a saved card or address apart, or nothing when no order can use it. */
export function orderItemDetail(
  type: "card" | "contact",
  preview: VaultPreview | undefined,
): string | undefined {
  const { card, contact } = preview ?? {};
  if (type === "card") return card && !cardExpired(card, new Date()) ? cardTitle(card) : undefined;
  return contact?.line1
    ? [contact.line1, contact.line2, contact.city].filter(Boolean).join(", ")
    : undefined;
}

/** What differs from the order as the bot asked it. */
export type PickedOrder = { card?: OrderChoice; shipTo?: OrderChoice };

/** A row's menu: the saved items its bot may use, and always the one the bot named. */
export function orderRow(
  items: readonly BotSecretMetadata[],
  order: AskOrder,
  key: "card" | "shipTo",
  picked: PickedOrder,
) {
  const current = order[key];
  if (!current) return undefined;
  const type = key === "card" ? "card" : "contact";
  const choices: OrderChoice[] = items.flatMap((item) => {
    const { name, title, updatedAt, allBots, botIds } = item;
    if (item.auth?.type !== type || item.policy === "off") return [];
    if (allBots === false && !botIds?.includes(order.botId)) return [];
    const detail = orderItemDetail(type, item.preview);
    if (!detail) return [];
    return [{ name, label: title === detail ? title : `${title} · ${detail}`, savedAt: updatedAt }];
  });
  const asked = choices.find(({ name }) => name === current.name) ?? {
    name: current.name,
    label: current.title,
    savedAt: "",
  };
  if (!choices.includes(asked)) choices.unshift(asked);
  const shown = picked[key] ?? asked;
  return {
    choices,
    value: shown.name,
    title: shown.label,
    // Choosing what the bot asked for again is no change.
    pick: (name: string): PickedOrder => ({
      ...picked,
      [key]: choices.find((entry) => entry.name === name && name !== current.name),
    }),
  };
}

/** The answer for what was picked, or nothing when the order is as the bot asked it. */
export function pickedOrderAnswer({ card, shipTo }: PickedOrder): string | undefined {
  if (!card && !shipTo) return undefined;
  const order: OrderPick = {
    ...(card && { card: { name: card.name, savedAt: card.savedAt } }),
    ...(shipTo && { shipTo: shipTo.name }),
  };
  return JSON.stringify({ order });
}
