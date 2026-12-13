import * as z from "zod";
import { Id } from "../ids.js";

/** Maximum distinct items a single chat's cart may hold. */
export const CART_MAX_ITEMS = 50;

/** Maximum quantity for a single item in a chat's cart. */
export const CART_MAX_QUANTITY = 99;

/** Unpaid cart items expire automatically after 14 days of inactivity. */
export const CART_RETENTION_DAYS = 14;
export const CART_RETENTION_MS = CART_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const CartCheckoutStatusSchema = z.enum(["idle", "checking_out", "needs_input"]);
export type CartCheckoutStatus = z.infer<typeof CartCheckoutStatusSchema>;

export const CartItemSchema = z.object({
  id: Id,
  itemKey: z.string().min(1).max(512),
  title: z.string().trim().min(1).max(200),
  store: z.string().trim().min(1).max(120).optional(),
  price: z.string().trim().min(1).max(80).optional(),
  image: z.string().max(2_048).optional(),
  href: z.string().max(2_048).optional(),
  quantity: z.number().int().min(1).max(CART_MAX_QUANTITY),
  checkoutStatus: CartCheckoutStatusSchema,
  checkoutId: z.string().min(1).max(120).optional(),
  checkoutStartedAt: z.string().optional(),
  expiresAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

export const CartAddItemInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  store: z.string().max(120).optional(),
  price: z.string().max(80).optional(),
  image: z.string().max(2_048).optional(),
  href: z.string().max(2_048).optional(),
  quantity: z.number().int().min(1).max(CART_MAX_QUANTITY).optional(),
});
export type CartAddItemInput = z.infer<typeof CartAddItemInputSchema>;

export const ThreadCartSchema = z.object({
  items: z.array(CartItemSchema),
});
export type ThreadCart = z.infer<typeof ThreadCartSchema>;

export const CartCheckoutResultSchema = z.object({
  checkoutId: z.string().min(1).max(120),
  /** True when the cart was already in an active checkout. */
  alreadyActive: z.boolean(),
  cart: ThreadCartSchema,
});
export type CartCheckoutResult = z.infer<typeof CartCheckoutResultSchema>;
