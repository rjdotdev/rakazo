// @vitest-environment jsdom
import type { CartItem } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatCartValue } from "./chat-cart-context";
import { ChatCartContext } from "./chat-cart-context";
import { ChatCartSheet } from "./chat-cart-sheet";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  useLingui: () => ({
    i18n: { locale: "en-US" },
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

vi.mock("@rakazo/chat-ui/web", async () => {
  const React = await import("react");
  return {
    RemoteImagesContext: React.createContext(true),
    remoteImageRenders: () => true,
    useLinkFavicon: () => ({ icon: undefined, unusable: () => {} }),
    useLinkPrompt: () => null,
  };
});

const items: CartItem[] = [
  {
    id: "c1",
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
  },
  {
    id: "c2",
    itemKey: "url:https://metrogoods.example.test/mug",
    title: "Metro travel mug",
    store: "Metro Goods",
    price: "$30.00",
    href: "https://metrogoods.example.test/mug",
    quantity: 1,
    checkoutStatus: "idle",
    expiresAt: "2026-12-27T00:00:00.000Z",
    createdAt: "2026-12-13T00:00:01.000Z",
    updatedAt: "2026-12-13T00:00:01.000Z",
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderSheet(overrides: Partial<ChatCartValue> = {}) {
  const value: ChatCartValue = {
    items,
    totalQuantity: 3,
    hasActiveCheckout: false,
    hasNeedsInput: false,
    open: true,
    setOpen: vi.fn(),
    returnToChat: vi.fn(),
    busy: false,
    quantityFor: () => 0,
    updateQuantity: vi.fn(),
    removeItem: vi.fn(),
    clearCart: vi.fn(),
    checkout: vi.fn(async () => {}),
    cancelCheckout: vi.fn(),
    ...overrides,
  };
  act(() =>
    root.render(
      <ChatCartContext value={value}>
        <ChatCartSheet />
      </ChatCartContext>,
    ),
  );
  return value;
}

describe("ChatCartSheet", () => {
  it("groups items by store, displays totals, stepper, menus, and wires Checkout", async () => {
    const value = renderSheet();
    const sheet = document.body.querySelector('[data-testid="chat-cart-sheet"]');
    expect(sheet?.textContent).toContain("Trail Supply");
    expect(sheet?.textContent).toContain("$48.00");
    expect(sheet?.textContent).toContain("Metro Goods");
    expect(sheet?.textContent).toContain("$30.00");
    expect(document.body.querySelector('[data-testid="cart-estimated-total"]')?.textContent).toBe(
      "$78.00",
    );
    expect(document.body.querySelector('[data-testid="cart-header-menu-trigger"]')).not.toBeNull();
    expect(
      document.body.querySelector('[aria-label="Actions for Metro travel mug"]'),
    ).not.toBeNull();

    const inc = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Increase quantity of Trail tumbler 30 oz"]',
    );
    act(() => inc!.click());
    expect(value.updateQuantity).toHaveBeenCalledWith("c1", 3);

    const checkoutBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="cart-checkout-button"]',
    );
    await act(async () => {
      checkoutBtn!.click();
    });
    expect(value.checkout).toHaveBeenCalledOnce();
  });

  it("shows Needs your input line status and Back to chat button while waiting on user", () => {
    const value = renderSheet({
      items: [
        { ...items[0]!, checkoutStatus: "checking_out" },
        { ...items[1]!, checkoutStatus: "needs_input" },
      ],
      hasActiveCheckout: true,
      hasNeedsInput: true,
    });
    const sheet = document.body.querySelector('[data-testid="chat-cart-sheet"]');
    expect(sheet?.textContent).toContain("Needs your input");
    expect(sheet?.textContent).toContain("Checking out…");

    const backBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="cart-return-to-chat-button"]',
    );
    expect(backBtn?.textContent).toContain("Back to chat");
    act(() => backBtn!.click());
    expect(value.returnToChat).toHaveBeenCalledOnce();
  });

  it("renders the empty state when there are no items", () => {
    renderSheet({ items: [], totalQuantity: 0 });
    const sheet = document.body.querySelector('[data-testid="chat-cart-sheet"]');
    expect(sheet?.textContent).toContain("Your cart is empty");
    expect(document.body.querySelector('[data-testid="cart-checkout-button"]')).toBeNull();
  });
});
