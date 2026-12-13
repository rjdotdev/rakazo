import { useLingui } from "@lingui/react/macro";
import type { CartAddItemInput, CartItem, ProductItem, ThreadCart } from "@rakazo/contracts";
import { cartItemFromProduct, cartItemKey, newClientId } from "@rakazo/core";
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
  open: boolean;
  setOpen: (open: boolean) => void;
  busy: boolean;
  quantityFor: (item: ProductItem) => number;
  addProduct?: (item: ProductItem) => void;
  updateQuantity?: (itemId: string, quantity: number) => void;
  removeItem?: (itemId: string) => void;
  clearCart?: () => void;
  checkout?: () => Promise<void>;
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
}: {
  target: { botId?: string; groupId?: string };
  enabled: boolean;
  focused: boolean;
  readOnly: boolean;
  onCheckedOut?: () => void;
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

  const checkoutSave = useSave<string>({
    save: async (text, send) => {
      await send("threads/send", {
        ...target,
        text,
        clientNonce: newClientId(),
      });
    },
    onSaved: () => {
      setOpen(false);
      onCheckedOut?.();
    },
    onFailed: (error) => Alert.alert(t`Could not check out`, errorText(error, t`Try again.`)),
  });

  const items = data?.items ?? [];
  const busy =
    add.pending || update.pending || remove.pending || clear.pending || checkoutSave.pending;
  const canWrite = enabled && !readOnly;

  const quantitiesByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) map.set(item.itemKey, item.quantity);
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
    if (!text) return;
    checkoutSave.run(text);
  }, [items, checkoutSave.run]);

  return useMemo(
    () => ({
      items,
      totalQuantity,
      open,
      setOpen,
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
      checkout: canWrite ? checkout : undefined,
    }),
    [
      items,
      totalQuantity,
      open,
      busy,
      quantityFor,
      canWrite,
      add.run,
      update.run,
      remove.run,
      clear.run,
      checkout,
    ],
  );
}
