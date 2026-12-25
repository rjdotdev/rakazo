import { t } from "@lingui/core/macro";
import type { AskOrder, AskReceipt } from "@rakazo/contracts";

/** The title of a card payment where the order is drawn below it, with its saved card in a row. */
export function paymentTitle({ site, cardSite }: AskOrder): string {
  return cardSite ? t`Pay on ${site} through ${cardSite}?` : t`Pay on ${site}?`;
}

/** A payment card's button: `updating` while another address is picked, which pays nothing. */
export function paymentActionLabel(id: string, { amount }: AskReceipt, updating: boolean): string {
  if (id === "deny") return t`Cancel`;
  if (updating) return t`Update order`;
  // The page may show no one clear amount.
  return amount && amount !== "?" ? t`Pay ${amount}` : t`Pay`;
}

/** How a payment card ended. The page may still have refused an approved press. */
export function paymentStatus(answer: string | undefined, updating: boolean): string {
  if (updating) return t`Updating the order. Nothing was charged.`;
  return answer === "deny" ? t`Cancelled. Nothing was charged.` : t`Approved`;
}
