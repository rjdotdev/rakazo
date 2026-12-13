import { useLingui } from "@lingui/react/macro";
import type { CartAddItemInput, CartItem, ProductItem, ThreadCart } from "@rakazo/contracts";
import { cartItemFromProduct, cartItemKey, newClientId, summarizeCart } from "@rakazo/core";
import { cartCheckoutText } from "@rakazo/i18n/cart-checkout";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { Alert } from "react-native";
import { useSpaceChanges } from "../../../lib/api/roster-signals";
import { errorText } from "../../../lib/api/user-error";
import { queryClient, refreshRpcQueries, rpcQuery, useSave } from "../../../lib/query/query";
import { useScreenQuery } from "../../../lib/query/screen-query";

export type ThreadCartModel = {
  items: readonly CartItem[];
  totalQuantity: number;
  hasActiveCheckout: boolean;
  hasNeedsInput: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  returnToChat: () => void;
  busy: boolean;
  quantityFor: (item: ProductItem) => number;
  addProduct?: (item: ProductItem) => void;
  updateQuantity?: (itemId: string, quantity: number) => void;
  removeItem?: (itemId: string) => void;
  clearCart?: () => void;
  checkout?: () => void;
  cancelCheckout?: () => void;
};

export const ThreadCartContext = createContext<ThreadCartModel | null>(null);

export function useThreadCartContext() {
  return useContext(ThreadCartContext);
}

export function useThreadCart({
  target,
  enabled,
  focused,
  readOnly,
  onCheckedOut,
  onReturnToChat,
}: {
  target: { botId?: string; groupId?: string };
  enabled: boolean;
  focused: boolean;
  readOnly: boolean;
  onCheckedOut?: () => void;
  onReturnToChat?: () => void;
}): ThreadCartModel {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const read = rpcQuery("threads/cart", target);
  const { data } = useScreenQuery(read, { enabled });
  useSpaceChanges("cart", () => refreshRpcQueries("threads/cart"), enabled && focused);

  const syncCart = useCallback(
    (next: ThreadCart) => {
      queryClient.setQueryData(read.queryKey, next);
    },
    [read.queryKey],
  );

  const returnToChat = useCallback(() => {
    setOpen(false);
    onReturnToChat?.();
  }, [onReturnToChat]);

  const add = useSave<CartAddItemInput>({
    save: async (item, send) => {
      const next = await send("threads/addToCart", { ...target, item });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not update cart`, errorText(error, t`Try again.`)),
  });

  const update = useSave<{ itemId: string; quantity: number }>({
    save: async ({ itemId, quantity }, send) => {
      const next = await send("threads/updateCartItem", { ...target, itemId, quantity });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not update cart`, errorText(error, t`Try again.`)),
  });

  const remove = useSave<string>({
    save: async (itemId, send) => {
      const next = await send("threads/removeCartItem", { ...target, itemId });
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not update cart`, errorText(error, t`Try again.`)),
  });

  const clear = useSave<void>({
    save: async (_input, send) => {
      const next = await send("threads/clearCart", target);
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not clear cart`, errorText(error, t`Try again.`)),
  });

  const cancel = useSave<void>({
    save: async (_input, send) => {
      const next = await send("threads/cancelCartCheckout", target);
      syncCart(next);
    },
    stale: [read.queryKey],
    onFailed: (error) => Alert.alert(t`Could not cancel checkout`, errorText(error, t`Try again.`)),
  });

  const checkoutSave = useSave<void>({
    save: async (_input, send) => {
      const started = await send("threads/startCartCheckout", target);
      syncCart(started.cart);
      const text = cartCheckoutText(started.cart.items);
      if (!started.alreadyActive && text) {
        await send("threads/send", {
          ...target,
          text,
          clientNonce: newClientId(),
        });
      }
    },
    stale: [read.queryKey],
    onSaved: () => {
      returnToChat();
      onCheckedOut?.();
    },
    onFailed: (error) => Alert.alert(t`Could not check out`, errorText(error, t`Try again.`)),
  });

  const items = data?.items ?? [];
  const summary = useMemo(() => summarizeCart(items), [items]);
  const busy =
    add.pending ||
    update.pending ||
    remove.pending ||
    clear.pending ||
    cancel.pending ||
    checkoutSave.pending;
  const canWrite = enabled && !readOnly;

  const quantitiesByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) map.set(item.itemKey, item.quantity);
    return map;
  }, [items]);

  const quantityFor = useCallback(
    (item: ProductItem) => {
      const candidate = cartItemFromProduct(item);
      if (!candidate) return 0;
      return quantitiesByKey.get(cartItemKey(candidate)) ?? 0;
    },
    [quantitiesByKey],
  );

  return useMemo(
    () => ({
      items,
      totalQuantity: summary.totalQuantity,
      hasActiveCheckout: summary.hasActiveCheckout,
      hasNeedsInput: summary.hasNeedsInput,
      open,
      setOpen,
      returnToChat,
      busy,
      quantityFor,
      addProduct: canWrite
        ? (item: ProductItem) => {
            const payload = cartItemFromProduct(item);
            if (payload) add.run(payload);
          }
        : undefined,
      updateQuantity: canWrite
        ? (itemId: string, quantity: number) => update.run({ itemId, quantity })
        : undefined,
      removeItem: canWrite ? (itemId: string) => remove.run(itemId) : undefined,
      clearCart: canWrite ? () => clear.run() : undefined,
      checkout: canWrite ? () => checkoutSave.run() : undefined,
      cancelCheckout: canWrite ? () => cancel.run() : undefined,
    }),
    [
      items,
      summary.totalQuantity,
      summary.hasActiveCheckout,
      summary.hasNeedsInput,
      open,
      returnToChat,
      busy,
      quantityFor,
      canWrite,
      add.run,
      update.run,
      remove.run,
      clear.run,
      checkoutSave.run,
      cancel.run,
    ],
  );
}
