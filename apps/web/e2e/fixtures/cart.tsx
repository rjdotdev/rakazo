import { I18nProvider } from "@lingui/react";
import { RemoteImagesContext } from "@rakazo/chat-ui/web";
import type { CartItem, ProductItem, ThreadMessage } from "@rakazo/contracts";
import { cartItemFromProduct, cartItemKey } from "@rakazo/core";
import { cartCheckoutText } from "@rakazo/i18n/cart-checkout";
import { BotAvatar, Button, Toaster, toast } from "@rakazo/ui-web";
import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/locale/i18n";
import type { ResolvedAppearance } from "../../src/lib/preferences/ui-appearance";
import { applyResolvedAppearance } from "../../src/lib/preferences/ui-appearance";
import { queryClient } from "../../src/lib/query/query";
import {
  ChatCartButton,
  ChatCartContext,
  ChatCartSheet,
} from "../../src/pages/shell/chat/cart/chat-cart";
import "../../src/styles.css";
import { productCards } from "./product-fixtures";
import { BOT, FixtureTranscript } from "./thread-fixture";

const params = new URLSearchParams(location.search);
const theme: ResolvedAppearance = params.get("theme") === "light" ? "light" : "dark";
const prefilled = params.get("prefilled") === "1";
const initiallyOpen = params.get("open") === "1";

function seedItems(): CartItem[] {
  if (!prefilled || productCards.kind !== "products") return [];
  const chosen = [
    { item: productCards.items[0]!, qty: 2 },
    { item: productCards.items[2]!, qty: 1 },
    { item: productCards.items[5]!, qty: 1 },
  ];
  return chosen.map(({ item, qty }, index) => {
    const payload = cartItemFromProduct(item)!;
    return {
      id: `cart-${index + 1}`,
      itemKey: cartItemKey(payload),
      ...payload,
      quantity: qty,
      createdAt: "2026-12-13T09:00:00.000Z",
      updatedAt: "2026-12-13T09:00:00.000Z",
    };
  });
}

const baseMessages: ThreadMessage[] = [
  {
    id: "m-1",
    threadId: "thread-1",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: "Compare insulated tumblers and mugs across stores." }],
    createdAt: "2026-12-13T09:00:00.000Z",
  },
  {
    id: "m-2",
    threadId: "thread-1",
    seq: 2,
    role: "bot",
    botId: BOT.botId,
    blocks: [
      {
        kind: "text",
        text: "Here are the top-rated options from Trail Supply, Metro Goods, and Camp Co. Add anything you want to your cart and I can check out across every store.",
      },
      productCards,
    ],
    createdAt: "2026-12-13T09:01:00.000Z",
  },
];

function CartFixtureApp() {
  const [items, setItems] = useState<CartItem[]>(seedItems);
  const [open, setOpenState] = useState(initiallyOpen);
  const setOpen = useCallback((next: boolean) => {
    if (next) toast.dismiss("cart-added");
    setOpenState(next);
  }, []);
  const [messages, setMessages] = useState<ThreadMessage[]>(baseMessages);

  useEffect(() => {
    applyResolvedAppearance(theme);
  }, []);

  const quantitiesByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) map.set(item.itemKey, item.quantity);
    return map;
  }, [items]);

  const totalQuantity = useMemo(() => items.reduce((sum, item) => sum + item.quantity, 0), [items]);

  const quantityFor = useCallback(
    (product: ProductItem) => {
      const payload = cartItemFromProduct(product);
      return payload ? (quantitiesByKey.get(cartItemKey(payload)) ?? 0) : 0;
    },
    [quantitiesByKey],
  );

  const addProduct = useCallback((product: ProductItem) => {
    const payload = cartItemFromProduct(product);
    if (!payload) return;
    const key = cartItemKey(payload);
    setItems((current) => {
      const existing = current.find((entry) => entry.itemKey === key);
      if (existing) {
        return current.map((entry) =>
          entry.itemKey === key ? { ...entry, quantity: entry.quantity + 1 } : entry,
        );
      }
      return [
        ...current,
        {
          id: `cart-${current.length + 1}`,
          itemKey: key,
          ...payload,
          quantity: 1,
          createdAt: "2026-12-13T09:02:00.000Z",
          updatedAt: "2026-12-13T09:02:00.000Z",
        },
      ];
    });
    toast.success("Added to cart", { id: "cart-added" });
  }, []);

  const updateQuantity = useCallback((itemId: string, quantity: number) => {
    setItems((current) =>
      quantity <= 0
        ? current.filter((entry) => entry.id !== itemId)
        : current.map((entry) => (entry.id === itemId ? { ...entry, quantity } : entry)),
    );
  }, []);

  const removeItem = useCallback((itemId: string) => {
    setItems((current) => current.filter((entry) => entry.id !== itemId));
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
  }, []);

  const checkout = useCallback(async () => {
    const text = cartCheckoutText(items);
    if (!text) return;
    setMessages((current) => [
      ...current,
      {
        id: `m-${current.length + 1}`,
        threadId: "thread-1",
        seq: current.length + 1,
        role: "user",
        blocks: [{ kind: "text", text }],
        createdAt: "2026-12-13T09:03:00.000Z",
      },
    ]);
    setOpen(false);
  }, [items]);

  const value = useMemo(
    () => ({
      items,
      totalQuantity,
      open,
      setOpen,
      busy: false,
      quantityFor,
      addProduct,
      updateQuantity,
      removeItem,
      clearCart,
      checkout,
    }),
    [
      items,
      totalQuantity,
      open,
      quantityFor,
      addProduct,
      updateQuantity,
      removeItem,
      clearCart,
      checkout,
    ],
  );

  return (
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <RemoteImagesContext.Provider value={true}>
          <ChatCartContext value={value}>
            <div className="relative h-dvh bg-background text-foreground">
              <div
                data-testid="chat-header"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 grid grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-2 px-3 pt-2 pb-3 md:px-[22px] [&_button]:pointer-events-auto"
              >
                <div />
                <Button variant="floating" className="h-auto min-w-0 gap-2 py-1 ps-1 pe-3.5">
                  <BotAvatar color={BOT.color} identity={BOT.botId} size={26} />
                  <span className="truncate text-body-lg font-medium text-foreground">
                    {BOT.name}
                  </span>
                </Button>
                <div className="flex items-center justify-self-end gap-2">
                  <ChatCartButton />
                </div>
              </div>
              <div className="h-full pt-12">
                <FixtureTranscript messages={messages} running={false} showToolActivity={false} />
              </div>
              <ChatCartSheet />
              <Toaster />
            </div>
          </ChatCartContext>
        </RemoteImagesContext.Provider>
      </QueryClientProvider>
    </I18nProvider>
  );
}

void bootstrapI18n().then(() => {
  createRoot(document.getElementById("root")!).render(<CartFixtureApp />);
});
