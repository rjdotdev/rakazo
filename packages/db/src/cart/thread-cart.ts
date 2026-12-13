import type { CartAddItemInput, CartItem, ThreadCart } from "@rakazo/contracts";
import { CART_MAX_ITEMS, CART_MAX_QUANTITY } from "@rakazo/contracts";
import {
  ClientError,
  cartItemKey,
  cartStoreName,
  flatProductText,
  productLinkHref,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "../database/transaction-retry.js";

const cartItemSelection = {
  id: true,
  itemKey: true,
  title: true,
  store: true,
  price: true,
  image: true,
  href: true,
  quantity: true,
  createdAt: true,
  updatedAt: true,
} as const;

type CartItemRow = Prisma.ThreadCartItemGetPayload<{ select: typeof cartItemSelection }>;

function toCartItem(row: CartItemRow): CartItem {
  const safeHref = productLinkHref(row.href ?? undefined);
  const safeImage = productLinkHref(row.image ?? undefined);
  return {
    id: row.id,
    itemKey: row.itemKey,
    title: row.title,
    ...(row.store ? { store: row.store } : {}),
    ...(row.price ? { price: row.price } : {}),
    ...(safeImage ? { image: safeImage } : {}),
    ...(safeHref ? { href: safeHref } : {}),
    quantity: Math.min(CART_MAX_QUANTITY, Math.max(1, row.quantity)),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function readCartRows(
  tx: Prisma.TransactionClient | PrismaClient,
  threadId: string,
): Promise<ThreadCart> {
  const rows = await tx.threadCartItem.findMany({
    where: { threadId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: cartItemSelection,
  });
  return { items: rows.map(toCartItem) };
}

function sanitizeCartInput(input: CartAddItemInput) {
  const title = flatProductText(input.title);
  if (!title) throw new ClientError("BAD_REQUEST", "Cart item needs a title.");
  const rawHref = input.href?.trim();
  const safeHref = productLinkHref(rawHref);
  if (rawHref && !safeHref) {
    throw new ClientError("BAD_REQUEST", "Product link must be an HTTPS address.");
  }
  const href = safeHref ? new URL(safeHref).href : undefined;
  const rawImage = input.image?.trim();
  const safeImage = productLinkHref(rawImage);
  const image = safeImage ? new URL(safeImage).href : undefined;
  const store = cartStoreName({ store: input.store, href });
  const price = flatProductText(input.price);
  const quantity = Math.min(CART_MAX_QUANTITY, Math.max(1, input.quantity ?? 1));
  const itemKey = cartItemKey({ title, store, href });
  return { itemKey, title, store, price, image, href, quantity };
}

/** Lists every item in a chat's cart, oldest first. */
export async function listThreadCart(prisma: PrismaClient, threadId: string): Promise<ThreadCart> {
  return readCartRows(prisma, threadId);
}

/** Adds an item to a chat's cart, incrementing quantity if the same item is already there. */
export async function addThreadCartItem(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    threadId: string;
    item: CartAddItemInput;
    addedByUserId?: string;
  },
): Promise<ThreadCart> {
  const clean = sanitizeCartInput(input.item);
  return prisma.$transaction(async (tx) => {
    // Serialize cart mutations with each other and with clearThread.
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    const existing = await tx.threadCartItem.findUnique({
      where: { threadId_itemKey: { threadId: input.threadId, itemKey: clean.itemKey } },
      select: { id: true, quantity: true, store: true, price: true, image: true, href: true },
    });
    if (existing) {
      const nextQuantity = Math.min(CART_MAX_QUANTITY, existing.quantity + clean.quantity);
      await tx.threadCartItem.update({
        where: { id: existing.id },
        data: {
          title: clean.title,
          store: clean.store ?? existing.store,
          price: clean.price ?? existing.price,
          image: clean.image ?? existing.image,
          href: clean.href ?? existing.href,
          quantity: nextQuantity,
        },
      });
    } else {
      const count = await tx.threadCartItem.count({ where: { threadId: input.threadId } });
      if (count >= CART_MAX_ITEMS) {
        throw new ClientError("CONFLICT", "Cart is full. Remove an item before adding another.");
      }
      await tx.threadCartItem.create({
        data: {
          spaceId: input.spaceId,
          threadId: input.threadId,
          itemKey: clean.itemKey,
          title: clean.title,
          store: clean.store ?? null,
          price: clean.price ?? null,
          image: clean.image ?? null,
          href: clean.href ?? null,
          quantity: clean.quantity,
          addedByUserId: input.addedByUserId ?? null,
        },
      });
    }
    return readCartRows(tx, input.threadId);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Sets a cart item's quantity; setting quantity to 0 removes the item. */
export async function updateThreadCartItem(
  prisma: PrismaClient,
  input: { threadId: string; itemId: string; quantity: number },
): Promise<ThreadCart> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    if (input.quantity <= 0) {
      await tx.threadCartItem.deleteMany({
        where: { id: input.itemId, threadId: input.threadId },
      });
      return readCartRows(tx, input.threadId);
    }
    const clamped = Math.min(CART_MAX_QUANTITY, input.quantity);
    const updated = await tx.threadCartItem.updateMany({
      where: { id: input.itemId, threadId: input.threadId },
      data: { quantity: clamped },
    });
    if (updated.count === 0) {
      throw new ClientError("NOT_FOUND", "Cart item not found.");
    }
    return readCartRows(tx, input.threadId);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Removes one item from a chat's cart. Idempotent when already absent. */
export async function removeThreadCartItem(
  prisma: PrismaClient,
  input: { threadId: string; itemId: string },
): Promise<ThreadCart> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await tx.threadCartItem.deleteMany({
      where: { id: input.itemId, threadId: input.threadId },
    });
    return readCartRows(tx, input.threadId);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Empties a chat's cart. */
export async function clearThreadCart(
  prisma: PrismaClient,
  input: { threadId: string },
): Promise<ThreadCart> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await tx.threadCartItem.deleteMany({ where: { threadId: input.threadId } });
    return { items: [] };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Clears a chat's cart inside an existing transaction (used by clearThread). */
export async function clearThreadCartInTransaction(
  tx: Prisma.TransactionClient,
  threadId: string,
): Promise<void> {
  if (!tx.threadCartItem) return;
  await tx.threadCartItem.deleteMany({ where: { threadId } });
}
