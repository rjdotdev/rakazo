import type { CartItem, ProductItem } from "@rakazo/contracts";
import { createContext, useContext } from "react";

export type ChatCartValue = {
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
  checkout?: () => Promise<void>;
  cancelCheckout?: () => void;
};

export const ChatCartContext = createContext<ChatCartValue | null>(null);

export function useChatCart() {
  return useContext(ChatCartContext);
}
