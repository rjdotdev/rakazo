import { CART_MAX_ITEMS, CART_MAX_QUANTITY, CART_RETENTION_MS } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  addThreadCartItem,
  cancelThreadCartCheckout,
  clearThreadCart,
  completeThreadCartItems,
  listPaidCartItemsForCheckout,
  listThreadCart,
  removeThreadCartItem,
  startThreadCartCheckout,
  updateThreadCartCheckoutStatus,
  updateThreadCartItem,
} from "./thread-cart.js";

type StoredRow = {
  id: string;
  spaceId: string;
  threadId: string;
  itemKey: string;
  title: string;
  store: string | null;
  price: string | null;
  image: string | null;
  href: string | null;
  quantity: number;
  checkoutStatus: string;
  checkoutId: string | null;
  checkoutStartedAt: Date | null;
  paidAt: Date | null;
  paidCheckoutId: string | null;
  expiresAt: Date;
  addedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type StoredPurchase = {
  id: string;
  threadId: string;
  operationKey: string;
  status: string;
  nextPollAt: Date | null;
  createdAt: Date;
};

type StoredPayment = {
  operationKey: string;
  releasedAt: Date | null;
};

function matchesWhere(row: StoredRow, where: Record<string, unknown>): boolean {
  if (where.threadId !== undefined && row.threadId !== where.threadId) return false;
  if (typeof where.id === "string" && row.id !== where.id) return false;
  if (
    where.id &&
    typeof where.id === "object" &&
    "in" in where.id &&
    !(where.id.in as string[]).includes(row.id)
  ) {
    return false;
  }
  if (where.paidAt === null && row.paidAt !== null) return false;
  if (
    where.paidAt &&
    typeof where.paidAt === "object" &&
    "not" in where.paidAt &&
    where.paidAt.not === null &&
    row.paidAt === null
  ) {
    return false;
  }
  if (where.paidCheckoutId !== undefined && row.paidCheckoutId !== where.paidCheckoutId)
    return false;
  if (
    where.checkoutStatus &&
    typeof where.checkoutStatus === "object" &&
    "in" in where.checkoutStatus &&
    !(where.checkoutStatus.in as string[]).includes(row.checkoutStatus)
  ) {
    return false;
  }
  if (where.expiresAt && typeof where.expiresAt === "object") {
    const cond = where.expiresAt as { gt?: Date; lte?: Date };
    if (cond.gt && !(row.expiresAt > cond.gt)) return false;
    if (cond.lte && !(row.expiresAt <= cond.lte)) return false;
  }
  return true;
}

function makeFakePrisma(
  initial: StoredRow[] = [],
  purchases: StoredPurchase[] = [],
  payments: StoredPayment[] = [],
) {
  let rows = [...initial];
  let seq = initial.length;
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "thread-1" }]),
    threadCartItem: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        rows
          .filter((row) => matchesWhere(row, where))
          .sort(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
          ),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { threadId_itemKey: { threadId: string; itemKey: string } } }) =>
          rows.find(
            (row) =>
              row.threadId === where.threadId_itemKey.threadId &&
              row.itemKey === where.threadId_itemKey.itemKey,
          ) ?? null,
      ),
      count: vi.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.filter((row) => matchesWhere(row, where)).length,
      ),
      create: vi.fn(async ({ data }: { data: Partial<StoredRow> }) => {
        seq += 1;
        const now = new Date(Date.UTC(2026, 11, 13, 0, 0, seq));
        const created: StoredRow = {
          id: `cart-${seq}`,
          spaceId: data.spaceId!,
          threadId: data.threadId!,
          itemKey: data.itemKey!,
          title: data.title!,
          store: data.store ?? null,
          price: data.price ?? null,
          image: data.image ?? null,
          href: data.href ?? null,
          quantity: data.quantity ?? 1,
          checkoutStatus: data.checkoutStatus ?? "idle",
          checkoutId: data.checkoutId ?? null,
          checkoutStartedAt: data.checkoutStartedAt ?? null,
          paidAt: data.paidAt ?? null,
          paidCheckoutId: data.paidCheckoutId ?? null,
          expiresAt: data.expiresAt!,
          addedByUserId: data.addedByUserId ?? null,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(created);
        return created;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<StoredRow> }) => {
          const row = rows.find((entry) => entry.id === where.id)!;
          Object.assign(row, data, { updatedAt: new Date(Date.UTC(2026, 11, 13, 0, 1, seq)) });
          return row;
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Partial<StoredRow> }) => {
          const matches = rows.filter((row) => matchesWhere(row, where));
          for (const row of matches) Object.assign(row, data);
          return { count: matches.length };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = rows.length;
        rows = rows.filter((row) => !matchesWhere(row, where));
        return { count: before - rows.length };
      }),
    },
    purchase: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { threadId: string; status: { in: string[] }; createdAt: { gte: Date } };
        }) =>
          purchases.filter(
            (p) =>
              p.threadId === where.threadId &&
              where.status.in.includes(p.status) &&
              p.createdAt >= where.createdAt.gte,
          ),
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; status: { in: string[] } };
          data: Partial<StoredPurchase>;
        }) => {
          const matches = purchases.filter(
            (p) => p.id === where.id && where.status.in.includes(p.status),
          );
          for (const p of matches) Object.assign(p, data);
          return { count: matches.length };
        },
      ),
    },
    payment: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { operationKey: string; releasedAt: null };
          data: { releasedAt: Date };
        }) => {
          const matches = payments.filter(
            (p) => p.operationKey === where.operationKey && p.releasedAt === null,
          );
          for (const p of matches) p.releasedAt = data.releasedAt;
          return { count: matches.length };
        },
      ),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
    threadCartItem: tx.threadCartItem,
    purchase: tx.purchase,
    payment: tx.payment,
  } as unknown as PrismaClient;
  return { prisma, tx, purchases, payments };
}

const DAY_0 = new Date("2026-12-01T00:00:00.000Z");

describe("thread cart persistence and checkout lifecycle", () => {
  it("adds items, increments quantity idempotently on duplicate links, and caps quantity", async () => {
    const { prisma } = makeFakePrisma();
    const first = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: {
        title: "Trail tumbler 30 oz",
        href: "https://trailsupply.example.test/tumbler",
        price: "$24.00",
        store: "Trail Supply",
      },
      addedByUserId: "user-1",
      now: DAY_0,
    });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]?.quantity).toBe(1);
    expect(first.items[0]?.checkoutStatus).toBe("idle");
    expect(new Date(first.items[0]!.expiresAt).getTime() - DAY_0.getTime()).toBe(CART_RETENTION_MS);

    const incremented = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: {
        title: "Trail tumbler 30 oz",
        href: "https://TrailSupply.Example.test/tumbler",
        quantity: 2,
      },
      now: DAY_0,
    });
    expect(incremented.items).toHaveLength(1);
    expect(incremented.items[0]?.quantity).toBe(3);

    const capped = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: {
        title: "Trail tumbler 30 oz",
        href: "https://trailsupply.example.test/tumbler",
        quantity: CART_MAX_QUANTITY,
      },
      now: DAY_0,
    });
    expect(capped.items[0]?.quantity).toBe(CART_MAX_QUANTITY);
  });

  it("enforces 14-day item retention on reads and prunes expired items on writes", async () => {
    const { prisma } = makeFakePrisma();
    await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Old mug" },
      now: DAY_0,
    });
    const day13 = new Date(DAY_0.getTime() + CART_RETENTION_MS - 1_000);
    const day14 = new Date(DAY_0.getTime() + CART_RETENTION_MS);

    expect((await listThreadCart(prisma, "thread-1", day13)).items).toHaveLength(1);
    expect((await listThreadCart(prisma, "thread-1", day14)).items).toHaveLength(0);

    const fresh = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Fresh mug" },
      now: day14,
    });
    expect(fresh.items.map((item) => item.title)).toEqual(["Fresh mug"]);
  });

  it("runs checkout state transitions, prevents double-buying paid lines, and cancels holds", async () => {
    const t0 = new Date("2026-12-13T10:00:00.000Z");
    const t1 = new Date("2026-12-13T10:02:00.000Z");
    const purchase: StoredPurchase = {
      id: "purch-1",
      threadId: "thread-1",
      operationKey: "op-1",
      status: "pending_approval",
      nextPollAt: t1,
      createdAt: t1,
    };
    const payment: StoredPayment = { operationKey: "op-1", releasedAt: null };
    const { prisma } = makeFakePrisma([], [purchase], [payment]);

    await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Trail tumbler", store: "Trail Supply", price: "$24.00" },
      now: t0,
    });
    const added = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Metro mug", store: "Metro Goods", price: "$30.00" },
      now: t0,
    });
    const [tumblerId, mugId] = added.items.map((row) => row.id) as [string, string];

    const started = await startThreadCartCheckout(prisma, { threadId: "thread-1", now: t0 });
    expect(started.alreadyActive).toBe(false);
    expect(started.cart.items.every((item) => item.checkoutStatus === "checking_out")).toBe(true);

    // Starting checkout again while active is idempotent.
    const duplicateStart = await startThreadCartCheckout(prisma, { threadId: "thread-1", now: t1 });
    expect(duplicateStart.alreadyActive).toBe(true);
    expect(duplicateStart.checkoutId).toBe(started.checkoutId);

    // Marking one store line as needs_input updates only that line.
    const waiting = await updateThreadCartCheckoutStatus(prisma, {
      threadId: "thread-1",
      checkoutStatus: "needs_input",
      itemIds: [mugId],
      now: t1,
    });
    expect(waiting.items.find((i) => i.id === mugId)?.checkoutStatus).toBe("needs_input");
    expect(waiting.items.find((i) => i.id === tumblerId)?.checkoutStatus).toBe("checking_out");

    // Completing Trail tumbler clears it from active cart and prevents buying it twice.
    const paid = await completeThreadCartItems(prisma, {
      threadId: "thread-1",
      itemIds: [tumblerId],
      now: t1,
    });
    expect(paid.completedIds).toEqual([tumblerId]);
    expect(paid.alreadyPaidIds).toEqual([]);
    expect(paid.cart.items.map((i) => i.id)).toEqual([mugId]);

    const secondPay = await completeThreadCartItems(prisma, {
      threadId: "thread-1",
      itemIds: [tumblerId],
      now: t1,
    });
    expect(secondPay.completedIds).toEqual([]);
    expect(secondPay.alreadyPaidIds).toEqual([tumblerId]);
    expect(await listPaidCartItemsForCheckout(prisma, "thread-1", started.checkoutId)).toEqual([
      { itemId: tumblerId, title: "Trail tumbler", store: "Trail Supply" },
    ]);

    // Cancelling checkout resets remaining lines to idle and cancels/releases the open purchase hold.
    const cancelled = await cancelThreadCartCheckout(prisma, { threadId: "thread-1", now: t1 });
    expect(cancelled.cart.items[0]?.checkoutStatus).toBe("idle");
    expect(cancelled.canceledPurchaseIds).toEqual(["purch-1"]);
    expect(purchase.status).toBe("canceled");
    expect(payment.releasedAt).toEqual(t1);
  });

  it("rejects non-HTTPS links and enforces the per-thread item limit", async () => {
    const { prisma } = makeFakePrisma();
    await expect(
      addThreadCartItem(prisma, {
        spaceId: "space-1",
        threadId: "thread-1",
        item: { title: "Bad link", href: "javascript:alert(1)" },
        now: DAY_0,
      }),
    ).rejects.toThrow(ClientError);

    const future = new Date(DAY_0.getTime() + CART_RETENTION_MS);
    const fullRows: StoredRow[] = Array.from({ length: CART_MAX_ITEMS }, (_, index) => ({
      id: `cart-${index}`,
      spaceId: "space-1",
      threadId: "thread-1",
      itemKey: `item:product-${index}|`,
      title: `Product ${index}`,
      store: null,
      price: null,
      image: null,
      href: null,
      quantity: 1,
      checkoutStatus: "idle",
      checkoutId: null,
      checkoutStartedAt: null,
      paidAt: null,
      paidCheckoutId: null,
      expiresAt: future,
      addedByUserId: null,
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, index)),
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, index)),
    }));
    const full = makeFakePrisma(fullRows);
    await expect(
      addThreadCartItem(full.prisma, {
        spaceId: "space-1",
        threadId: "thread-1",
        item: { title: "One too many" },
        now: DAY_0,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("updates quantity, deletes when set to 0, removes idempotently, and clears", async () => {
    const { prisma } = makeFakePrisma();
    const added = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Metro mug", store: "Metro Goods", price: "$30.00" },
      now: DAY_0,
    });
    const itemId = added.items[0]!.id;

    const updated = await updateThreadCartItem(prisma, {
      threadId: "thread-1",
      itemId,
      quantity: 4,
      now: DAY_0,
    });
    expect(updated.items[0]?.quantity).toBe(4);

    const zeroed = await updateThreadCartItem(prisma, {
      threadId: "thread-1",
      itemId,
      quantity: 0,
      now: DAY_0,
    });
    expect(zeroed.items).toHaveLength(0);

    await expect(
      updateThreadCartItem(prisma, {
        threadId: "thread-1",
        itemId: "missing",
        quantity: 2,
        now: DAY_0,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(
      (await removeThreadCartItem(prisma, { threadId: "thread-1", itemId: "missing", now: DAY_0 }))
        .items,
    ).toEqual([]);

    await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Camp thermos" },
      now: DAY_0,
    });
    expect((await clearThreadCart(prisma, { threadId: "thread-1" })).items).toEqual([]);
  });
});
