import { plural, t } from "@lingui/core/macro";
import type { CartItem } from "@rakazo/contracts";
import { flatProductText, productLinkHref, summarizeCart } from "@rakazo/core";

/**
 * Formats a chat message asking the bot to check out the current cart, grouped by store,
 * with quantities, unit prices and safe product links.
 */
export function cartCheckoutText(items: readonly CartItem[]): string | undefined {
  if (items.length === 0) return undefined;
  const { groups, totalQuantity, storeCount } = summarizeCart(items);
  const itemSummary = plural(totalQuantity, { one: "# item", other: "# items" });
  const storeSummary = plural(storeCount, { one: "# store", other: "# stores" });
  const header =
    storeCount > 1
      ? t`Check out my cart (${itemSummary} across ${storeSummary}):`
      : t`Check out my cart (${itemSummary}):`;

  const sections = groups.map((group) => {
    const storeLabel = group.storeName ?? t`Other store`;
    const lines = group.items.map((item) => {
      const title = flatProductText(item.title) ?? item.title;
      const price = flatProductText(item.price);
      const href = productLinkHref(item.href);
      const url = href ? new URL(href).href : undefined;
      return `- ${item.quantity}x ${title}${price ? ` (${price})` : ""}${url ? `: ${url}` : ""}`;
    });
    return `${storeLabel}:\n${lines.join("\n")}`;
  });

  return `${header}\n\n${sections.join("\n\n")}`;
}
