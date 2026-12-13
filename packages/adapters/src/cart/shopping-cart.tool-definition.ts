import type { ConnectorTool } from "@rakazo/adapter-kit";
import { CART_MAX_ITEMS, CART_MAX_QUANTITY, CartCheckoutStatusSchema } from "@rakazo/contracts";
import { z } from "zod";

export const SHOPPING_CART_TOOL = "shopping_cart";

export const ShoppingCartInputSchema = z.strictObject({
  action: z
    .enum([
      "view",
      "add",
      "update",
      "remove",
      "clear",
      "set_checkout_status",
      "complete_items",
      "cancel_checkout",
    ])
    .describe(
      "Operation on this chat's cart: view lists active items grouped by store with checkout status, add adds or increments an item, update changes quantity (0 removes it), remove deletes one item, clear empties the cart, set_checkout_status sets checking_out/needs_input/idle on checkout lines, complete_items marks paid lines complete and clears them from the active cart (preventing double purchase), cancel_checkout resets active checkout lines back to idle.",
    ),
  itemId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Cart item ID from view (required for update and remove)."),
  itemIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(CART_MAX_ITEMS)
    .optional()
    .describe(
      "Cart item IDs from view (required for complete_items; optional for set_checkout_status to target specific lines, defaulting to all active lines).",
    ),
  checkoutStatus: CartCheckoutStatusSchema.optional().describe(
    "Checkout state for set_checkout_status: needs_input while waiting on the user, checking_out while actively placing orders, or idle.",
  ),
  title: z.string().trim().min(1).max(200).optional().describe("Product title (required for add)."),
  store: z.string().max(120).optional().describe("Store or merchant name (for add)."),
  price: z
    .string()
    .max(80)
    .optional()
    .describe("Unit price string as shown, e.g. $24.00 or CHF 49.00 (for add)."),
  href: z.string().max(2_048).optional().describe("HTTPS product URL (for add)."),
  image: z.string().max(2_048).optional().describe("HTTPS product photo URL (for add)."),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(CART_MAX_QUANTITY)
    .optional()
    .describe("Item quantity (1..99 for add, 0..99 for update where 0 removes the item)."),
});

export const shoppingCartTool: ConnectorTool = {
  name: SHOPPING_CART_TOOL,
  description:
    "View or edit this chat's shopping cart across stores and track checkout state. Use view before checking out to read items grouped by store with quantities, links, totals and checkout status. Use set_checkout_status with needs_input whenever waiting on user details, login or payment approval. Use complete_items as each store's order succeeds so paid lines clear immediately and are never bought twice. Never invent prices or links.",
  inputSchema: z.toJSONSchema(ShoppingCartInputSchema, { io: "input" }),
};
