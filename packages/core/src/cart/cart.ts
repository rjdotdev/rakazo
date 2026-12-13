import type { CartAddItemInput, CartItem, ProductItem } from "@rakazo/contracts";
import {
  flatProductText,
  productLinkHref,
  productPhotos,
  productStoreName,
} from "../messages/product-text.js";
import { textHash } from "../primitives/text-hash.js";

const MAX_KEY_RAW_LENGTH = 400;

export type ParsedCartPrice = {
  currency: string;
  amount: number;
};

export type CartSubtotal = {
  currency: string;
  amount: number;
  /** True when every item in the group had a parseable price in this currency. */
  complete: boolean;
};

export type CartStoreGroup = {
  /** Stable lowercase grouping key (empty string when store is unknown). */
  storeKey: string;
  /** Display name of the store, or undefined when unknown (clients localize the fallback). */
  storeName?: string;
  items: CartItem[];
  itemCount: number;
  subtotal?: CartSubtotal;
};

export type CartSummary = {
  groups: CartStoreGroup[];
  totalQuantity: number;
  storeCount: number;
  /** True when any item is checking out or waiting on user input. */
  hasActiveCheckout: boolean;
  /** True when any item is waiting on user input during checkout. */
  hasNeedsInput: boolean;
  /** Single-currency estimated total across all stores, omitted when currencies mix or none parse. */
  total?: CartSubtotal;
};

function capKey(prefix: string, body: string): string {
  const full = `${prefix}:${body}`;
  if (full.length <= MAX_KEY_RAW_LENGTH) return full;
  return `${prefix}:${body.slice(0, 200)}#${textHash(full).toString(36)}:${full.length}`;
}

/**
 * Deterministic key identifying a product in a chat's cart, shared across backend and clients
 * so product cards match items already in the cart without extra queries.
 */
export function cartItemKey(item: { title: string; store?: string; href?: string }): string {
  const safeHref = productLinkHref(item.href);
  if (safeHref) {
    return capKey("url", new URL(safeHref).href);
  }
  const title = (flatProductText(item.title) ?? "").toLowerCase();
  const store = (flatProductText(item.store) ?? "").toLowerCase();
  return capKey("item", `${title}|${store}`);
}

/**
 * Resolves the store label for a cart item: explicit store name, else link host without www.
 */
export function cartStoreName(item: Pick<CartItem, "store" | "href">): string | undefined {
  return productStoreName({
    store: flatProductText(item.store),
    href: productLinkHref(item.href),
  });
}

/**
 * Converts a product card item into a clean cart add payload, or undefined if the item is
 * already ordered, has no title, or has no safe HTTPS product link.
 */
export function cartItemFromProduct(
  item: Pick<ProductItem, "title" | "price" | "store" | "href" | "orderHref" | "images">,
): CartAddItemInput | undefined {
  const href = productLinkHref(item.href);
  const title = flatProductText(item.title);
  if (item.orderHref || !href || !title) return undefined;
  const price = flatProductText(item.price);
  const store = cartStoreName({ store: item.store, href });
  const image = productPhotos(item)[0];
  return {
    title,
    href: new URL(href).href,
    ...(store ? { store } : {}),
    ...(price ? { price } : {}),
    ...(image ? { image: new URL(image).href } : {}),
  };
}

const SYMBOL_CURRENCIES: ReadonlyArray<readonly [symbol: string, currency: string]> = [
  ["US$", "USD"],
  ["CA$", "CAD"],
  ["C$", "CAD"],
  ["AU$", "AUD"],
  ["A$", "AUD"],
  ["NZ$", "NZD"],
  ["HK$", "HKD"],
  ["S$", "SGD"],
  ["R$", "BRL"],
  ["MX$", "MXN"],
  ["$", "USD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["¥", "JPY"],
  ["₹", "INR"],
  ["₩", "KRW"],
];

const ISO_CURRENCIES = new Set([
  "USD",
  "EUR",
  "GBP",
  "CAD",
  "AUD",
  "NZD",
  "JPY",
  "INR",
  "CHF",
  "SEK",
  "NOK",
  "DKK",
  "MXN",
  "BRL",
  "SGD",
  "HKD",
  "KRW",
  "ISK",
  "PLN",
  "CZK",
  "HUF",
  "RON",
  "TRY",
  "ILS",
  "ZAR",
  "AED",
  "SAR",
  "THB",
  "TWD",
  "PHP",
  "MYR",
  "IDR",
  "VND",
]);

/** Non-ISO short currency label that appears without a symbol (e.g. "299 kr", "kr 299"). */
const GENERIC_KRONA_CODE = "KR";

function parseNumericAmount(raw: string): number | undefined {
  const cleaned = raw.replaceAll(/\s+/g, "");
  if (!/^\d[\d.,]*$/.test(cleaned)) return undefined;
  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  let normalized: string;
  if (hasComma && hasDot) {
    // Whichever separator comes last is the decimal separator.
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    if (lastComma > lastDot) {
      // European format: 1.299,50
      const [intPart, decPart] = [cleaned.slice(0, lastComma), cleaned.slice(lastComma + 1)];
      if (!/^\d{1,2}$/.test(decPart) || !/^\d{1,3}(\.\d{3})*$/.test(intPart)) return undefined;
      normalized = `${intPart.replaceAll(".", "")}.${decPart}`;
    } else {
      // US/UK format: 1,299.50
      const [intPart, decPart] = [cleaned.slice(0, lastDot), cleaned.slice(lastDot + 1)];
      if (!/^\d{1,2}$/.test(decPart) || !/^\d{1,3}(,\d{3})*$/.test(intPart)) return undefined;
      normalized = `${intPart.replaceAll(",", "")}.${decPart}`;
    }
  } else if (hasComma) {
    const parts = cleaned.split(",");
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1]!) && /^\d+$/.test(parts[0]!)) {
      // Decimal comma: 19,50
      normalized = `${parts[0]}.${parts[1]}`;
    } else if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      // Thousands comma: 3,000
      normalized = cleaned.replaceAll(",", "");
    } else {
      return undefined;
    }
  } else if (hasDot) {
    const parts = cleaned.split(".");
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1]!) && /^\d+$/.test(parts[0]!)) {
      normalized = cleaned;
    } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replaceAll(".", "");
    } else {
      return undefined;
    }
  } else {
    normalized = cleaned;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value * 100) / 100;
}

/**
 * Parses a single unambiguous unit price string (such as "$24.00", "€19,50", "12.99 GBP").
 * Returns undefined for ranges, recurring rates, or free-text labels so totals never mislead.
 */
export function parseCartPrice(price: string | undefined): ParsedCartPrice | undefined {
  const text = flatProductText(price);
  if (!text) return undefined;
  // Reject ranges, slashes (per-month/unit), or negative signs.
  if (/[-–—/]/.test(text)) return undefined;

  let currency: string | undefined;
  let rest = text;

  // Check prefix currency code (e.g. "USD 24.00", "CHF 49.00", "CHF49.00", "SEK 299")
  const prefixCode = rest.match(/^([A-Za-z]{3})\s*(?=\d)(.+)$/);
  if (prefixCode && ISO_CURRENCIES.has(prefixCode[1]!.toUpperCase())) {
    currency = prefixCode[1]!.toUpperCase();
    rest = prefixCode[2]!.trim();
  }

  // Check suffix currency code (e.g. "24.00 EUR", "299 SEK", "49.00CHF")
  if (!currency) {
    const suffixCode = rest.match(/^(.+?)\s*([A-Za-z]{3})$/);
    if (suffixCode && ISO_CURRENCIES.has(suffixCode[2]!.toUpperCase())) {
      currency = suffixCode[2]!.toUpperCase();
      rest = suffixCode[1]!.trim();
    }
  }

  // Check generic Nordic krona suffix/prefix ("299 kr", "299 kr.", "kr 299", "kr. 299")
  if (!currency) {
    const suffixKr = rest.match(/^(.+?)\s*kr\.?$/i);
    if (suffixKr) {
      currency = GENERIC_KRONA_CODE;
      rest = suffixKr[1]!.trim();
    } else {
      const prefixKr = rest.match(/^kr\.?\s*(?=\d)(.+)$/i);
      if (prefixKr) {
        currency = GENERIC_KRONA_CODE;
        rest = prefixKr[1]!.trim();
      }
    }
  }

  // Check prefix or suffix currency symbol
  if (!currency) {
    for (const [symbol, code] of SYMBOL_CURRENCIES) {
      if (rest.startsWith(symbol)) {
        currency = code;
        rest = rest.slice(symbol.length).trim();
        break;
      }
      if (rest.endsWith(symbol)) {
        currency = code;
        rest = rest.slice(0, -symbol.length).trim();
        break;
      }
    }
  }

  if (!currency) return undefined;
  const amount = parseNumericAmount(rest);
  if (amount === undefined) return undefined;
  return { currency, amount };
}

/** Formats a parsed cart total using Intl.NumberFormat for the reader's locale. */
export function formatCartTotal(total: CartSubtotal, locale = "en"): string {
  let formatted: string;
  if (total.currency === GENERIC_KRONA_CODE) {
    const isWhole = Math.abs(total.amount - Math.round(total.amount)) < 1e-6;
    const number = new Intl.NumberFormat(locale, {
      minimumFractionDigits: isWhole ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(total.amount);
    formatted = `${number} kr`;
  } else {
    try {
      formatted = new Intl.NumberFormat(locale, {
        style: "currency",
        currency: total.currency,
      }).format(total.amount);
    } catch {
      formatted = `${total.currency} ${total.amount.toFixed(2)}`;
    }
  }
  return total.complete ? formatted : `${formatted}+`;
}

function subtotalFor(items: readonly CartItem[]): CartSubtotal | undefined {
  let currency: string | undefined;
  let totalCents = 0;
  let parsedCount = 0;
  for (const item of items) {
    const parsed = parseCartPrice(item.price);
    if (!parsed) continue;
    if (currency === undefined) currency = parsed.currency;
    else if (currency !== parsed.currency) return undefined;
    totalCents += Math.round(parsed.amount * 100) * item.quantity;
    parsedCount += 1;
  }
  if (!currency || parsedCount === 0) return undefined;
  return {
    currency,
    amount: totalCents / 100,
    complete: parsedCount === items.length,
  };
}

/**
 * Groups cart items by store in first-seen order and computes per-store and overall totals
 * when prices are parseable in a single currency.
 */
export function summarizeCart(items: readonly CartItem[]): CartSummary {
  const byKey = new Map<string, CartStoreGroup>();
  let totalQuantity = 0;

  for (const item of items) {
    const storeName = cartStoreName(item);
    const storeKey = (storeName ?? "").toLowerCase();
    let group = byKey.get(storeKey);
    if (!group) {
      group = {
        storeKey,
        ...(storeName ? { storeName } : {}),
        items: [],
        itemCount: 0,
      };
      byKey.set(storeKey, group);
    }
    group.items.push(item);
    group.itemCount += item.quantity;
    totalQuantity += item.quantity;
  }

  const groups = [...byKey.values()].map((group) => {
    const subtotal = subtotalFor(group.items);
    return subtotal ? { ...group, subtotal } : group;
  });

  const total = subtotalFor(items);
  const hasNeedsInput = items.some((item) => item.checkoutStatus === "needs_input");
  const hasActiveCheckout =
    hasNeedsInput || items.some((item) => item.checkoutStatus === "checking_out");
  return {
    groups,
    totalQuantity,
    storeCount: groups.length,
    hasActiveCheckout,
    hasNeedsInput,
    ...(total ? { total } : {}),
  };
}
