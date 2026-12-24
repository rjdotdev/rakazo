import type { ProductItem, Shipment } from "@rakazo/contracts";
import { composerDraftKey } from "@rakazo/core";
import { flightPickText, productBuyText } from "@rakazo/i18n/product-buy";
import { restockNotifyText } from "@rakazo/i18n/restock-notify";
import { offerComposerText } from "../../../lib/composer/composer-draft";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { useChatCart } from "./chat-cart";
import { ProductsBlockView } from "./products-block";
import { ShipmentCard } from "./shipment-card";

export function ProductMessage({
  messageId,
  items,
  shipment,
  updated,
  checkedAt,
  offset,
  target,
}: {
  messageId: string;
  items: readonly ProductItem[];
  shipment?: Shipment;
  updated: boolean;
  /** When the message was posted. */
  checkedAt: string;
  offset: number;
  target: ArtifactTarget;
}) {
  const cart = useChatCart();
  if (shipment) return <ShipmentCard {...{ items, shipment, updated, checkedAt }} />;
  function offer(text: string | undefined) {
    if (text) offerComposerText(composerDraftKey(target), text);
  }
  return (
    <ProductsBlockView
      items={items}
      onBuy={(item) => offer(productBuyText(item))}
      onNotifyRestock={(item) => offer(restockNotifyText(item))}
      onPickFlight={(flight, fare) => offer(flightPickText(flight, fare))}
      onBuyFromCart={
        cart?.checkout
          ? (index) => {
              const entry = cart.entry(messageId, offset + index);
              if (entry) cart.checkout?.([entry]);
            }
          : undefined
      }
      inCart={cart ? (index) => Boolean(cart.entry(messageId, offset + index)) : undefined}
      onCart={
        cart?.setItem
          ? (index, inCart) => cart.setItem?.({ messageId, index: offset + index, inCart })
          : undefined
      }
    />
  );
}
