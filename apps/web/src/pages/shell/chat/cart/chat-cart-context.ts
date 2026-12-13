import type { CartItem, ProductItem } from "@rakazo/contracts";
import { createContext, useContext } from "react";

export type ChatCartValue = {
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

export const ChatCartContext = createContext<ChatCartValue | null>(null);

export function useChatCart() {
  return useContext(ChatCartContext);
}
