import type { AskOrder, MessageBlock } from "@rakazo/contracts";
import { cardPaymentTitle } from "@rakazo/core";
import { z } from "zod";
import type { Prisma } from "../database/client.js";
import { JsonObject, readJsonColumn } from "../database/json-column.js";

/** What the person picked on a payment card, looked up among their own saved items. */
export type OrderChange = {
  card?: { name: string; title: string; savedAt: string };
  shipTo?: { name: string; title: string };
};

type Ask = Extract<MessageBlock, { kind: "ask" }>;

export const ORDER_CHANGED = "order_changed";

const CardPayment = z.looseObject({ actions: z.array(JsonObject), cardApproval: JsonObject });

/**
 * How the picked order answers its card, or nothing when the card offered no such choice. Another
 * address can change shipping and tax, so the total on that card is never paid.
 */
export function orderAnswerOf(ask: Ask, { card, shipTo }: OrderChange) {
  const { order } = ask;
  if ((card && !order?.card) || (shipTo && !order?.shipTo && !order?.shipToUnnamed))
    return undefined;
  return shipTo ? "deny" : "allow";
}

/** Another address sends the bot back to the checkout; another card replaces the one it named. */
export function orderEffectChange(
  effect: { id: string; request: unknown },
  { card, shipTo }: OrderChange,
): { result?: Prisma.InputJsonObject; request?: Prisma.InputJsonObject } {
  if (shipTo)
    return {
      result: {
        code: ORDER_CHANGED,
        error: `The user made this choice on the payment card: ship to their saved contact ${shipTo.name}${
          card ? ` and pay with their saved card ${card.name}` : ""
        }. Nothing was paid. Set the address on the checkout, then make the paying call again without asking first; the new payment card shows them the new total.`,
      },
    };
  if (!card) return {};
  const request = readJsonColumn(
    CardPayment,
    effect.request,
    { table: "external_effects", column: "request", id: effect.id },
    "reject",
  );
  const { name, title, savedAt } = card;
  return {
    request: {
      ...request,
      actions: request.actions.map((step) =>
        step.kind === "fill_card" && step.card ? { ...step, card: name } : step,
      ),
      cardApproval: {
        ...request.cardApproval,
        card: name,
        title,
        savedAt,
        ...(name !== request.cardApproval.card && { picked: true }),
      },
    } as Prisma.InputJsonObject,
  };
}

/** The answered card with what was picked, by name and title only. */
export function orderBlockChange({ order }: Ask, { card, shipTo }: OrderChange): Partial<Ask> {
  if (!order) return {};
  const picked: AskOrder = {
    ...order,
    ...(card && { card: { name: card.name, title: card.title } }),
    ...(shipTo && { shipTo: { name: shipTo.name, title: shipTo.title }, changed: true }),
  };
  return {
    order: picked,
    // Apps that don't draw the order read the card's name in the title.
    ...(picked.card && { text: cardPaymentTitle({ ...picked, card: picked.card }) }),
  };
}
