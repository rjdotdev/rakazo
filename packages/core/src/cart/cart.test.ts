import type { CartItem, ProductItem } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  cartItemFromProduct,
  cartItemKey,
  formatCartTotal,
  parseCartPrice,
  summarizeCart,
} from "./cart.js";

function item(overrides: Partial<CartItem> = {}): CartItem {
  return {
    id: "item-1",
    itemKey: "url:https://trailsupply.example.test/tumbler",
    title: "Trail tumbler 30 oz",
    store: "Trail Supply",
    price: "$24.00",
    href: "https://trailsupply.example.test/tumbler",
    quantity: 1,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

describe("cartItemKey", () => {
  it("normalizes equivalent HTTPS URLs to the same key", () => {
    const a = cartItemKey({ title: "Tumbler", href: "https://Shop.Example.test/tumbler" });
    const b = cartItemKey({ title: "Different title", href: "https://shop.example.test/tumbler" });
    expect(a).toBe(b);
    expect(a).toBe("url:https://shop.example.test/tumbler");
  });

  it("caps long URLs deterministically under 512 chars", () => {
    const longUrl = `https://shop.example.test/${"a".repeat(600)}`;
    const key1 = cartItemKey({ title: "Long", href: longUrl });
    const key2 = cartItemKey({ title: "Long", href: longUrl });
    expect(key1).toBe(key2);
    expect(key1.length).toBeLessThan(300);
  });

  it("falls back to normalized title and store when no safe link exists", () => {
    expect(cartItemKey({ title: "  Trail   Tumbler ", store: "Trail Supply" })).toBe(
      "item:trail tumbler|trail supply",
    );
  });
});

describe("cartItemFromProduct", () => {
  const baseProduct: ProductItem = {
    title: "Trail tumbler 30 oz",
    price: "$24.00",
    href: "https://www.trailsupply.example.test/tumbler",
    images: ["https://images.example.test/tumbler.png"],
  };

  it("converts a buyable product card and derives store from host when absent", () => {
    expect(cartItemFromProduct(baseProduct)).toEqual({
      title: "Trail tumbler 30 oz",
      price: "$24.00",
      href: "https://www.trailsupply.example.test/tumbler",
      store: "trailsupply.example.test",
      image: "https://images.example.test/tumbler.png",
    });
  });

  it("returns undefined for already-ordered items or unsafe links", () => {
    expect(
      cartItemFromProduct({
        ...baseProduct,
        orderHref: "https://trailsupply.example.test/orders/1",
      }),
    ).toBeUndefined();
    expect(
      cartItemFromProduct({
        ...baseProduct,
        href: "http://insecure.example.test/item",
      }),
    ).toBeUndefined();
  });
});

describe("parseCartPrice", () => {
  it("parses symbols, ISO codes, and US/EU decimal separators", () => {
    expect(parseCartPrice("$24.00")).toEqual({ currency: "USD", amount: 24 });
    expect(parseCartPrice("$1,299.99")).toEqual({ currency: "USD", amount: 1299.99 });
    expect(parseCartPrice("€19,50")).toEqual({ currency: "EUR", amount: 19.5 });
    expect(parseCartPrice("€1.299,50")).toEqual({ currency: "EUR", amount: 1299.5 });
    expect(parseCartPrice("12.99 GBP")).toEqual({ currency: "GBP", amount: 12.99 });
    expect(parseCartPrice("CA$45.00")).toEqual({ currency: "CAD", amount: 45 });
    expect(parseCartPrice("¥3,000")).toEqual({ currency: "JPY", amount: 3000 });
    expect(parseCartPrice("₹1,499")).toEqual({ currency: "INR", amount: 1499 });
  });

  it("rejects ranges, recurring rates, and free-text labels", () => {
    expect(parseCartPrice("$24.00 - $30.00")).toBeUndefined();
    expect(parseCartPrice("$1,299.99-$4,999.99-per-unit-before-tax")).toBeUndefined();
    expect(parseCartPrice("$24/mo")).toBeUndefined();
    expect(parseCartPrice("From $24")).toBeUndefined();
    expect(parseCartPrice("Free")).toBeUndefined();
  });
});

describe("summarizeCart", () => {
  it("groups items across stores in first-seen order with exact subtotals and total", () => {
    const summary = summarizeCart([
      item({ id: "1", store: "Trail Supply", price: "$24.00", quantity: 2 }),
      item({
        id: "2",
        itemKey: "url:https://metrogoods.example.test/mug",
        title: "Metro travel mug",
        store: "Metro Goods",
        price: "$30.00",
        href: "https://metrogoods.example.test/mug",
        quantity: 1,
      }),
      item({
        id: "3",
        itemKey: "url:https://trailsupply.example.test/ceramic",
        title: "Ceramic tumbler",
        store: "Trail Supply",
        price: "$28.00",
        href: "https://trailsupply.example.test/ceramic",
        quantity: 1,
      }),
    ]);

    expect(summary.totalQuantity).toBe(4);
    expect(summary.storeCount).toBe(2);
    expect(summary.groups.map((g) => g.storeName)).toEqual(["Trail Supply", "Metro Goods"]);
    expect(summary.groups[0]?.subtotal).toEqual({ currency: "USD", amount: 76, complete: true });
    expect(summary.groups[1]?.subtotal).toEqual({ currency: "USD", amount: 30, complete: true });
    expect(summary.total).toEqual({ currency: "USD", amount: 106, complete: true });
    expect(formatCartTotal(summary.total!, "en-US")).toBe("$106.00");
  });

  it("marks partial totals when an item lacks a parseable price and omits mixed-currency totals", () => {
    const partial = summarizeCart([
      item({ id: "1", price: "$10.00", quantity: 1 }),
      item({ id: "2", itemKey: "k2", price: undefined, quantity: 1 }),
    ]);
    expect(partial.total).toEqual({ currency: "USD", amount: 10, complete: false });
    expect(formatCartTotal(partial.total!, "en-US")).toBe("$10.00+");

    const mixed = summarizeCart([
      item({ id: "1", store: "US Shop", price: "$10.00", quantity: 1 }),
      item({ id: "2", itemKey: "k2", store: "EU Shop", price: "€10,00", quantity: 1 }),
    ]);
    expect(mixed.groups[0]?.subtotal).toEqual({ currency: "USD", amount: 10, complete: true });
    expect(mixed.groups[1]?.subtotal).toEqual({ currency: "EUR", amount: 10, complete: true });
    expect(mixed.total).toBeUndefined();
  });
});
