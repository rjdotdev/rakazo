import type {
  CartAddItemInput,
  CartCheckoutResult,
  CartCheckoutStatus,
  CartItem,
  ThreadCart,
} from "@rakazo/contracts";
import {
  CART_MAX_ITEMS,
  CART_MAX_QUANTITY,
  CART_RETENTION_MS,
  CartCheckoutStatusSchema,
} from "@rakazo/contracts";
import {
  ClientError,
  cartItemKey,
  cartStoreName,
  flatProductText,
  newClientId,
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
  checkoutStatus: true,
  checkoutId: true,
  checkoutStartedAt: true,
  paidAt: true,
  paidCheckoutId: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

type CartItemRow = Prisma.ThreadCartItemGetPayload<{ select: typeof cartItemSelection }>;

function parseCheckoutStatus(raw: string): CartCheckoutStatus {
  const parsed = CartCheckoutStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : "idle";
}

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
    checkoutStatus: parseCheckoutStatus(row.checkoutStatus),
    ...(row.checkoutId ? { checkoutId: row.checkoutId } : {}),
    ...(row.checkoutStartedAt ? { checkoutStartedAt: row.checkoutStartedAt.toISOString() } : {}),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function expiresAtFrom(now: Date): Date {
  return new Date(now.getTime() + CART_RETENTION_MS);
}

async function pruneExpiredRows(
  tx: Prisma.TransactionClient | PrismaClient,
  threadId: string,
  now: Date,
): Promise<void> {
  await tx.threadCartItem.deleteMany({
    where: { threadId, expiresAt: { lte: now } },
  });
}

async function readActiveCartRows(
  tx: Prisma.TransactionClient | PrismaClient,
  threadId: string,
  now: Date,
): Promise<ThreadCart> {
  const rows = await tx.threadCartItem.findMany({
    where: { threadId, paidAt: null, expiresAt: { gt: now } },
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

/** Lists every active (unpaid, unexpired) item in a chat's cart, oldest first. */
export async function listThreadCart(
  prisma: PrismaClient,
  threadId: string,
  now = new Date(),
): Promise<ThreadCart> {
  return readActiveCartRows(prisma, threadId, now);
}

/** Lists lines already paid during the given checkout so the bot never buys them twice. */
export async function listPaidCartItemsForCheckout(
  prisma: PrismaClient,
  threadId: string,
  checkoutId: string,
): Promise<Array<{ itemId: string; title: string; store?: string }>> {
  const rows = await prisma.threadCartItem.findMany({
    where: { threadId, paidCheckoutId: checkoutId, paidAt: { not: null } },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true, store: true },
  });
  return rows.map((row) => ({
    itemId: row.id,
    title: row.title,
    ...(row.store ? { store: row.store } : {}),
  }));
}

/** Adds an item to a chat's cart, incrementing quantity if already active or reviving a previously paid item. */
export async function addThreadCartItem(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    threadId: string;
    item: CartAddItemInput;
    addedByUserId?: string;
    now?: Date;
  },
): Promise<ThreadCart> {
  const clean = sanitizeCartInput(input.item);
  const now = input.now ?? new Date();
  const nextExpiry = expiresAtFrom(now);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    const existing = await tx.threadCartItem.findUnique({
      where: { threadId_itemKey: { threadId: input.threadId, itemKey: clean.itemKey } },
      select: {
        id: true,
        quantity: true,
        store: true,
        price: true,
        image: true,
        href: true,
        paidAt: true,
      },
    });
    if (existing) {
      const wasPaid = existing.paidAt !== null;
      if (wasPaid) {
        const activeCount = await tx.threadCartItem.count({
          where: { threadId: input.threadId, paidAt: null, expiresAt: { gt: now } },
        });
        if (activeCount >= CART_MAX_ITEMS) {
          throw new ClientError("CONFLICT", "Cart is full. Remove an item before adding another.");
        }
      }
      const nextQuantity = wasPaid
        ? clean.quantity
        : Math.min(CART_MAX_QUANTITY, existing.quantity + clean.quantity);
      await tx.threadCartItem.update({
        where: { id: existing.id },
        data: {
          title: clean.title,
          store: clean.store ?? existing.store,
          price: clean.price ?? existing.price,
          image: clean.image ?? existing.image,
          href: clean.href ?? existing.href,
          quantity: nextQuantity,
          expiresAt: nextExpiry,
          ...(wasPaid
            ? {
                paidAt: null,
                paidCheckoutId: null,
                checkoutStatus: "idle",
                checkoutId: null,
                checkoutStartedAt: null,
              }
            : {}),
        },
      });
    } else {
      const activeCount = await tx.threadCartItem.count({
        where: { threadId: input.threadId, paidAt: null, expiresAt: { gt: now } },
      });
      if (activeCount >= CART_MAX_ITEMS) {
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
          checkoutStatus: "idle",
          expiresAt: nextExpiry,
          addedByUserId: input.addedByUserId ?? null,
        },
      });
    }
    return readActiveCartRows(tx, input.threadId, now);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Sets a cart item's quantity; setting quantity to 0 removes the item. */
export async function updateThreadCartItem(
  prisma: PrismaClient,
  input: { threadId: string; itemId: string; quantity: number; now?: Date },
): Promise<ThreadCart> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    if (input.quantity <= 0) {
      await tx.threadCartItem.deleteMany({
        where: { id: input.itemId, threadId: input.threadId, paidAt: null },
      });
      return readActiveCartRows(tx, input.threadId, now);
    }
    const clamped = Math.min(CART_MAX_QUANTITY, input.quantity);
    const updated = await tx.threadCartItem.updateMany({
      where: { id: input.itemId, threadId: input.threadId, paidAt: null },
      data: { quantity: clamped, expiresAt: expiresAtFrom(now) },
    });
    if (updated.count === 0) {
      throw new ClientError("NOT_FOUND", "Cart item not found.");
    }
    return readActiveCartRows(tx, input.threadId, now);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Removes one unpaid item from a chat's cart. Idempotent when already absent. */
export async function removeThreadCartItem(
  prisma: PrismaClient,
  input: { threadId: string; itemId: string; now?: Date },
): Promise<ThreadCart> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    await tx.threadCartItem.deleteMany({
      where: { id: input.itemId, threadId: input.threadId, paidAt: null },
    });
    return readActiveCartRows(tx, input.threadId, now);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Empties a chat's cart completely. */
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

/**
 * Transitions active cart lines into checking_out atomically.
 * Idempotent if a checkout is already active for this thread.
 */
export async function startThreadCartCheckout(
  prisma: PrismaClient,
  input: { threadId: string; now?: Date },
): Promise<CartCheckoutResult> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    const active = await tx.threadCartItem.findMany({
      where: { threadId: input.threadId, paidAt: null, expiresAt: { gt: now } },
      select: { id: true, checkoutStatus: true, checkoutId: true },
    });
    if (active.length === 0) {
      throw new ClientError("CONFLICT", "Cart is empty.");
    }
    const existing = active.find((row) => row.checkoutStatus !== "idle" && row.checkoutId);
    if (existing?.checkoutId) {
      return {
        checkoutId: existing.checkoutId,
        alreadyActive: true,
        cart: await readActiveCartRows(tx, input.threadId, now),
      };
    }
    const checkoutId = newClientId();
    await tx.threadCartItem.updateMany({
      where: { threadId: input.threadId, paidAt: null, expiresAt: { gt: now } },
      data: {
        checkoutStatus: "checking_out",
        checkoutId,
        checkoutStartedAt: now,
        expiresAt: expiresAtFrom(now),
      },
    });
    return {
      checkoutId,
      alreadyActive: false,
      cart: await readActiveCartRows(tx, input.threadId, now),
    };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Cancels an active checkout, returning checking_out/needs_input lines to idle and returning
 * the earliest checkoutStartedAt so callers can release any open purchase holds.
 */
export async function cancelThreadCartCheckout(
  prisma: PrismaClient,
  input: { threadId: string; now?: Date },
): Promise<{ cart: ThreadCart; cancelledSince: Date | null; canceledPurchaseIds: string[] }> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    const active = await tx.threadCartItem.findMany({
      where: {
        threadId: input.threadId,
        paidAt: null,
        checkoutStatus: { in: ["checking_out", "needs_input"] },
      },
      select: { id: true, checkoutStartedAt: true },
    });
    let cancelledSince: Date | null = null;
    for (const row of active) {
      if (row.checkoutStartedAt && (!cancelledSince || row.checkoutStartedAt < cancelledSince)) {
        cancelledSince = row.checkoutStartedAt;
      }
    }
    await tx.threadCartItem.updateMany({
      where: {
        threadId: input.threadId,
        paidAt: null,
        checkoutStatus: { in: ["checking_out", "needs_input"] },
      },
      data: {
        checkoutStatus: "idle",
        checkoutId: null,
        checkoutStartedAt: null,
      },
    });
    // Cancel any open purchase approvals created during this checkout and release their spending holds.
    const canceledPurchaseIds: string[] = [];
    if (cancelledSince && tx.purchase) {
      const openPurchases = await tx.purchase.findMany({
        where: {
          threadId: input.threadId,
          status: { in: ["pending_approval", "needs_action"] },
          createdAt: { gte: cancelledSince },
        },
        select: { id: true, operationKey: true },
      });
      for (const purchase of openPurchases) {
        const updated = await tx.purchase.updateMany({
          where: {
            id: purchase.id,
            status: { in: ["pending_approval", "needs_action"] },
          },
          data: { status: "canceled", nextPollAt: null },
        });
        if (updated.count > 0) {
          canceledPurchaseIds.push(purchase.id);
          if (tx.payment) {
            await tx.payment.updateMany({
              where: { operationKey: purchase.operationKey, releasedAt: null },
              data: { releasedAt: now },
            });
          }
        }
      }
    }
    return {
      cart: await readActiveCartRows(tx, input.threadId, now),
      cancelledSince,
      canceledPurchaseIds,
    };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** Updates checkoutStatus on specific items (or all active items if itemIds is omitted). */
export async function updateThreadCartCheckoutStatus(
  prisma: PrismaClient,
  input: {
    threadId: string;
    checkoutStatus: CartCheckoutStatus;
    itemIds?: readonly string[];
    now?: Date;
  },
): Promise<ThreadCart> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    const where = {
      threadId: input.threadId,
      paidAt: null,
      expiresAt: { gt: now },
      ...(input.itemIds?.length ? { id: { in: [...input.itemIds] } } : {}),
    };
    const data =
      input.checkoutStatus === "idle"
        ? { checkoutStatus: "idle", checkoutId: null, checkoutStartedAt: null }
        : {
            checkoutStatus: input.checkoutStatus,
            expiresAt: expiresAtFrom(now),
          };
    await tx.threadCartItem.updateMany({ where, data });
    return readActiveCartRows(tx, input.threadId, now);
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/**
 * Marks purchased cart lines as paid so they clear from the active cart immediately and cannot
 * be purchased twice during the same checkout.
 */
export async function completeThreadCartItems(
  prisma: PrismaClient,
  input: { threadId: string; itemIds: readonly string[]; now?: Date },
): Promise<{
  completedIds: string[];
  alreadyPaidIds: string[];
  cart: ThreadCart;
}> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR NO KEY UPDATE`;
    await pruneExpiredRows(tx, input.threadId, now);
    const matching = await tx.threadCartItem.findMany({
      where: { threadId: input.threadId, id: { in: [...input.itemIds] } },
      select: { id: true, paidAt: true, checkoutId: true },
    });
    const completedIds: string[] = [];
    const alreadyPaidIds: string[] = [];
    for (const row of matching) {
      if (row.paidAt) {
        alreadyPaidIds.push(row.id);
      } else {
        completedIds.push(row.id);
        await tx.threadCartItem.update({
          where: { id: row.id },
          data: {
            paidAt: now,
            paidCheckoutId: row.checkoutId ?? "paid",
            checkoutStatus: "idle",
            checkoutId: null,
            checkoutStartedAt: null,
            expiresAt: expiresAtFrom(now),
          },
        });
      }
    }
    return {
      completedIds,
      alreadyPaidIds,
      cart: await readActiveCartRows(tx, input.threadId, now),
    };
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
