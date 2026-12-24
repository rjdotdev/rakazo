import type { MessageBlock, ProductItem, Shipment } from "@rakazo/contracts";
import { ProductsBlock } from "@rakazo/contracts";
import { stripDirectionalControls } from "./text-safety.js";

export function messageProductItems(blocks: readonly MessageBlock[]): ProductItem[] {
  return blocks.flatMap((block) => (block.kind === "products" ? block.items : []));
}

/** Cart positions count every product in the message, including those in preceding blocks. */
export function productOffset(blocks: readonly MessageBlock[], blockIndex: number) {
  return messageProductItems(blocks.slice(0, blockIndex)).length;
}

/**
 * A product field as text-only readers show it: one line, directional controls dropped. Joiners
 * stay: emoji and joined scripts need them.
 */
export const flatProductText = (value: string | undefined) =>
  (value &&
    stripDirectionalControls(value)
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()) ||
  undefined;

const STAGE_TEXT = {
  ordered: "ordered",
  in_transit: "in transit",
  out_for_delivery: "out for delivery",
  delivered: "delivered",
  cancelled: "cancelled",
} satisfies Record<NonNullable<Shipment["stage"]>, string>;

function shipmentTextLine(shipment: Shipment, links: boolean): string {
  const { stage, arrival } = shipment;
  const carrier = flatProductText(shipment.carrier);
  const order = flatProductText(shipment.orderNumber);
  const tracking = links ? flatProductText(shipment.trackingHref) : undefined;
  const details = [
    stage ? STAGE_TEXT[stage] : "status unknown",
    arrival && stage !== "cancelled" && (stage === "delivered" ? arrival : `arrives ${arrival}`),
    carrier,
    order && `order ${order}`,
  ].filter(Boolean);
  return `Shipment: ${details.join(", ")}${tracking ? ` (track: ${tracking})` : ""}`;
}

/**
 * A products block as plain lines (title, variant, price, stock, store, link, order link), one per
 * item, then its shipment's, for text-only readers, so a sold-out item never reads as one to buy.
 */
export function productTextLines(block: unknown, { links = true } = {}): string[] {
  const parsed = ProductsBlock.safeParse(block);
  if (!parsed.success) return [];
  const { items, shipment } = parsed.data;
  const lines = items.flatMap((item) => {
    const title = flatProductText(item.title);
    if (!title) return [];
    const variant = flatProductText(item.variant);
    const details = [flatProductText(item.price), item.inStock === false ? "out of stock" : ""]
      .filter(Boolean)
      .join(", ");
    const store = flatProductText(item.store);
    const href = links ? flatProductText(item.href) : undefined;
    const order = links ? flatProductText(item.orderHref) : undefined;
    return [
      `${title}${variant ? ` (${variant})` : ""}${details ? `: ${details}` : ""}${store ? ` (${store})` : ""}${href ? ` (${href})` : ""}${order ? ` (order: ${order})` : ""}`,
    ];
  });
  return shipment ? [...lines, shipmentTextLine(shipment, links)] : lines;
}
