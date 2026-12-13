import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { CartAddItemInput, ProductItem, ThreadCart } from "@rakazo/contracts";
import { cartItemFromProduct, cartItemKey, newClientId } from "@rakazo/core";
import { cartCheckoutText } from "@rakazo/i18n/cart-checkout";
import { Badge, Button, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ShoppingCart } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconTooltip } from "../../../../components/IconTooltip";
import { composerDraftKey, offerComposerText } from "../../../../lib/composer/composer-draft";
import type { ChatTarget } from "../../../../lib/query/query";
import { queryClient, useSave, useSpaceQueries } from "../../../../lib/query/query";
import { errorText } from "../../../../lib/query/user-error";
import { ChatCartContext, useChatCart } from "./chat-cart-context";
import { ChatCartSheet } from "./chat-cart-sheet";

export { ChatCartContext, useChatCart } from "./chat-cart-context";
export { ChatCartSheet } from "./chat-cart-sheet";

export function ChatCartProvider({
  target,
  onSendMessage,
  children,
}: {
  target?: ChatTarget;
  /** Sends the checkout message in chat; falls back to offering it in the composer. */
  onSendMessage?: (text: string, mentions: never[], clientNonce: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [open, setOpenState] = useState(false);
  const setOpen = useCallback((next: boolean) => {
    if (next) toast.dismiss("cart-added");
    setOpenState(next);
  }, []);
  const targetKey = target ? ("groupId" in target ? target.groupId : target.botId) : undefined;
  useEffect(() => {
    setOpenState(false);
  }, [targetKey]);

  const read = queries.threads.cart.queryOptions({
    input: target ?? {},
    enabled: Boolean(target),
    refetchOnWindowFocus: "always",
  });
  const { data } = useQuery(read);
  const syncCart = useCallback(
    (next: ThreadCart) => {
      queryClient.setQueryData(read.queryKey, next);
    },
    [read.queryKey],
  );

  const add = useSave<CartAddItemInput>({
    save: async (item, rpc) => {
      const next = await rpc.threads.addToCart({ ...target, item });
      syncCart(next);
    },
    stale: [read.queryKey],
    onSaved: () => toast.success(t`Added to cart`, { id: "cart-added" }),
    onFailed: (error) => toast.error(errorText(error, t`Could not update cart`)),
  });

  const update = useSave<{ itemId: string; quantity: number }>({
    save: async ({ itemId, quantity }, rpc) => {
      const next = await rpc.threads.updateCartItem({ ...target, itemId, quantity });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => toast.error(errorText(error, t`Could not update cart`)),
  });

  const remove = useSave<string>({
    save: async (itemId, rpc) => {
      const next = await rpc.threads.removeCartItem({ ...target, itemId });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => toast.error(errorText(error, t`Could not update cart`)),
  });

  const clear = useSave<void>({
    save: async (_input, rpc) => {
      const next = await rpc.threads.clearCart({ ...target });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => toast.error(errorText(error, t`Could not clear cart`)),
  });

  const addRun = useRef(add.run);
  addRun.current = add.run;
  const updateRun = useRef(update.run);
  updateRun.current = update.run;
  const removeRun = useRef(remove.run);
  removeRun.current = remove.run;
  const clearRun = useRef(clear.run);
  clearRun.current = clear.run;
  const onSendRef = useRef(onSendMessage);
  onSendRef.current = onSendMessage;

  const items = data?.items ?? [];
  const busy = add.pending || update.pending || remove.pending || clear.pending;

  const quantitiesByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      map.set(item.itemKey, item.quantity);
    }
    return map;
  }, [items]);

  const totalQuantity = useMemo(() => items.reduce((sum, item) => sum + item.quantity, 0), [items]);

  const quantityFor = useCallback(
    (item: ProductItem) => {
      const candidate = cartItemFromProduct(item);
      if (!candidate) return 0;
      return quantitiesByKey.get(cartItemKey(candidate)) ?? 0;
    },
    [quantitiesByKey],
  );

  const checkout = useCallback(async () => {
    const text = cartCheckoutText(items);
    if (!text || !target) return;
    const sent = onSendRef.current ? await onSendRef.current(text, [], newClientId()) : false;
    if (!sent) offerComposerText(composerDraftKey(target), text);
    setOpen(false);
  }, [items, target]);

  const value = useMemo(
    () => ({
      items,
      totalQuantity,
      open,
      setOpen,
      busy,
      quantityFor,
      addProduct: target
        ? (item: ProductItem) => {
            const payload = cartItemFromProduct(item);
            if (payload) addRun.current(payload);
          }
        : undefined,
      updateQuantity: target
        ? (itemId: string, quantity: number) => updateRun.current({ itemId, quantity })
        : undefined,
      removeItem: target ? (itemId: string) => removeRun.current(itemId) : undefined,
      clearCart: target ? () => clearRun.current() : undefined,
      checkout: target ? checkout : undefined,
    }),
    [items, totalQuantity, open, busy, quantityFor, target, checkout],
  );

  return (
    <ChatCartContext value={value}>
      {children}
      <ChatCartSheet />
    </ChatCartContext>
  );
}

/** Floating Cart button in the chat header; appears once the cart holds at least one item. */
export function ChatCartButton() {
  const { t } = useLingui();
  const cart = useChatCart();
  if (!cart || cart.totalQuantity <= 0) return null;
  const count = cart.totalQuantity;
  const label = t`Cart (${plural(count, { one: "# item", other: "# items" })})`;
  return (
    <IconTooltip label={label}>
      <Button
        type="button"
        variant="floating"
        size="lg"
        data-testid="chat-cart-button"
        aria-label={label}
        aria-expanded={cart.open}
        onClick={() => cart.setOpen(true)}
        className="app-no-drag gap-1.5 px-3"
      >
        <ShoppingCart strokeWidth={1.75} className="size-4.5" aria-hidden="true" />
        <Badge
          variant="secondary"
          className="h-5 min-w-5 justify-center rounded-full px-1.5 text-caption font-semibold tabular-nums"
        >
          {count}
        </Badge>
      </Button>
    </IconTooltip>
  );
}
