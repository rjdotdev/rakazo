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

/** The saved cards or addresses a payment card's bot may use. */
function orderChoices(
  items: readonly BotSecretMetadata[],
  order: AskOrder,
  key: keyof PickedOrder,
): OrderChoice[] {
  const type = key === "card" ? "card" : "contact";
  return items.flatMap((item) => {
    const { name, title, updatedAt, allBots, botIds } = item;
    if (item.auth?.type !== type || item.policy === "off") return [];
    if (allBots === false && !botIds?.includes(order.botId)) return [];
    const detail = orderItemDetail(type, item.preview);
    if (!detail) return [];
    return [{ name, label: title === detail ? title : `${title} · ${detail}`, savedAt: updatedAt }];
  });
}

/** Whether the person may change something on the card, so their saved items are read. */
export function orderCanChange({ card, shipTo, shipToUnnamed }: AskOrder): boolean {
  return Boolean(card || shipTo || shipToUnnamed);
}

/**
 * The picks as the list holds them now, or `picked` itself when none of them was saved again. Once an
 * answer was `refused`, the card the bot named is sent as the person sees it now, like a picked one.
 */
export function currentPicks(
  items: readonly BotSecretMetadata[],
  order: AskOrder,
  picked: PickedOrder,
  refused: boolean,
): PickedOrder {
  const named = { card: refused ? order.card : undefined, shipTo: undefined };
  const now = (key: keyof PickedOrder) =>
    orderChoices(items, order, key).find(
      ({ name }) => name === (picked[key] ?? named[key])?.name,
    ) ?? picked[key];
  const [card, shipTo] = [now("card"), now("shipTo")];
  return card?.savedAt === picked.card?.savedAt && shipTo?.savedAt === picked.shipTo?.savedAt
    ? picked
    : { card, shipTo };
}

/** A row's menu: the items its bot may use, and always the one the bot named and the one picked. */
export function orderRow(
  items: readonly BotSecretMetadata[],
  order: AskOrder,
  key: keyof PickedOrder,
  picked: PickedOrder,
  /** Stands for the address while the bot named none. */
  unnamed: string,
) {
  if (key === "card" && order.typedCard)
    return { choices: [], value: "", title: order.typedCard, pick: () => picked };
  const current =
    order[key] ??
    (key === "shipTo" && order.shipToUnnamed ? { name: "", title: unnamed } : undefined);
  if (!current) return undefined;
  const choices = orderChoices(items, order, key);
  const asked = choices.find(({ name }) => name === current.name) ?? {
    name: current.name,
    label: current.title,
    savedAt: "",
  };
  const shown = picked[key] ?? asked;
  for (const chosen of [shown, asked])
    if (!choices.some(({ name }) => name === chosen.name)) choices.unshift(chosen);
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
