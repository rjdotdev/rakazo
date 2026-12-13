import type { ConnectorTool } from "@rakazo/adapter-kit";
import { CART_MAX_QUANTITY } from "@rakazo/contracts";
import { z } from "zod";

export const SHOPPING_CART_TOOL = "shopping_cart";

export const ShoppingCartInputSchema = z.strictObject({
  action: z
    .enum(["view", "add", "update", "remove", "clear"])
    .describe(
      "Operation on this chat's cart: view lists items grouped by store, add adds or increments an item, update changes quantity (0 removes it), remove deletes one item, clear empties the cart.",
    ),
  itemId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Cart item ID from view (required for update and remove)."),
  title: z.string().trim().min(1).max(200).optional().describe("Product title (required for add)."),
  store: z.string().max(120).optional().describe("Store or merchant name (for add)."),
  price: z
    .string()
    .max(80)
    .optional()
    .describe("Unit price string as shown, e.g. $24.00 (for add)."),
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
    "View or edit this chat's shopping cart across stores. Use view before checking out to read items grouped by store with quantities, links and totals. Use add, update, remove or clear to keep the cart in sync as the user shops or as each store's order completes. Never invent prices or links.",
  inputSchema: z.toJSONSchema(ShoppingCartInputSchema, { io: "input" }),
};
