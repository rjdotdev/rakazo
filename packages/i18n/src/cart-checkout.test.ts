import type { CartItem } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { cartCheckoutText } from "./cart-checkout.js";

const base: CartItem = {
  id: "1",
  itemKey: "url:https://trailsupply.example.test/tumbler",
  title: "Trail tumbler 30 oz",
  store: "Trail Supply",
  price: "$24.00",
  href: "https://trailsupply.example.test/tumbler",
  quantity: 2,
  checkoutStatus: "idle",
  expiresAt: "2026-12-27T00:00:00.000Z",
  createdAt: "2026-12-13T00:00:00.000Z",
  updatedAt: "2026-12-13T00:00:00.000Z",
};

describe("cartCheckoutText", () => {
  it("returns undefined for an empty cart", () => {
    expect(cartCheckoutText([])).toBeUndefined();
  });

  it("formats a multi-store checkout request with quantities, prices and links", () => {
    const text = cartCheckoutText([
      base,
      {
        ...base,
        id: "2",
        itemKey: "url:https://metrogoods.example.test/mug",
        title: "Metro travel mug",
        store: "Metro Goods",
        price: "$30.00",
        href: "https://metrogoods.example.test/mug",
        quantity: 1,
      },
    ]);
    expect(text).toBe(
      [
        "Check out my cart (3 items across 2 stores):",
        "",
        "Trail Supply:",
        "- 2x Trail tumbler 30 oz ($24.00): https://trailsupply.example.test/tumbler",
        "",
        "Metro Goods:",
        "- 1x Metro travel mug ($30.00): https://metrogoods.example.test/mug",
      ].join("\n"),
    );
  });
});
