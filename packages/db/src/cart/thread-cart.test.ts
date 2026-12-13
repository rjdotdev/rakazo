import { CART_MAX_ITEMS, CART_MAX_QUANTITY } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  addThreadCartItem,
  clearThreadCart,
  removeThreadCartItem,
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
  addedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function makeFakePrisma(initial: StoredRow[] = []) {
  let rows = [...initial];
  let seq = initial.length;
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "thread-1" }]),
    threadCartItem: {
      findMany: vi.fn(async ({ where }: { where: { threadId: string } }) =>
        rows
          .filter((row) => row.threadId === where.threadId)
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
        async ({ where }: { where: { threadId: string } }) =>
          rows.filter((row) => row.threadId === where.threadId).length,
      ),
      create: vi.fn(
        async ({ data }: { data: Omit<StoredRow, "id" | "createdAt" | "updatedAt"> }) => {
          seq += 1;
          const now = new Date(Date.UTC(2026, 11, 13, 0, 0, seq));
          const created: StoredRow = { id: `cart-${seq}`, ...data, createdAt: now, updatedAt: now };
          rows.push(created);
          return created;
        },
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<StoredRow> }) => {
          const row = rows.find((entry) => entry.id === where.id)!;
          Object.assign(row, data, { updatedAt: new Date(Date.UTC(2026, 11, 13, 0, 1, seq)) });
          return row;
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; threadId: string };
          data: { quantity: number };
        }) => {
          const matches = rows.filter(
            (row) => row.id === where.id && row.threadId === where.threadId,
          );
          for (const row of matches) row.quantity = data.quantity;
          return { count: matches.length };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { id?: string; threadId: string } }) => {
        const before = rows.length;
        rows = rows.filter(
          (row) =>
            !(row.threadId === where.threadId && (where.id === undefined || row.id === where.id)),
        );
        return { count: before - rows.length };
      }),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
    threadCartItem: tx.threadCartItem,
  } as unknown as PrismaClient;
  return { prisma, tx };
}

describe("thread cart persistence", () => {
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
    });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]?.quantity).toBe(1);

    const incremented = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: {
        title: "Trail tumbler 30 oz",
        href: "https://TrailSupply.Example.test/tumbler",
        quantity: 2,
      },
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
    });
    expect(capped.items[0]?.quantity).toBe(CART_MAX_QUANTITY);
  });

  it("rejects non-HTTPS links and enforces the per-thread item limit", async () => {
    const { prisma } = makeFakePrisma();
    await expect(
      addThreadCartItem(prisma, {
        spaceId: "space-1",
        threadId: "thread-1",
        item: { title: "Bad link", href: "javascript:alert(1)" },
      }),
    ).rejects.toThrow(ClientError);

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
      addedByUserId: null,
      createdAt: new Date(Date.UTC(2026, 11, 13, 0, 0, index)),
      updatedAt: new Date(Date.UTC(2026, 11, 13, 0, 0, index)),
    }));
    const full = makeFakePrisma(fullRows);
    await expect(
      addThreadCartItem(full.prisma, {
        spaceId: "space-1",
        threadId: "thread-1",
        item: { title: "One too many" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("updates quantity, deletes when set to 0, removes idempotently, and clears", async () => {
    const { prisma } = makeFakePrisma();
    const added = await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Metro mug", store: "Metro Goods", price: "$30.00" },
    });
    const itemId = added.items[0]!.id;

    const updated = await updateThreadCartItem(prisma, {
      threadId: "thread-1",
      itemId,
      quantity: 4,
    });
    expect(updated.items[0]?.quantity).toBe(4);

    const zeroed = await updateThreadCartItem(prisma, {
      threadId: "thread-1",
      itemId,
      quantity: 0,
    });
    expect(zeroed.items).toHaveLength(0);

    await expect(
      updateThreadCartItem(prisma, { threadId: "thread-1", itemId: "missing", quantity: 2 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(
      (await removeThreadCartItem(prisma, { threadId: "thread-1", itemId: "missing" })).items,
    ).toEqual([]);

    await addThreadCartItem(prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      item: { title: "Camp thermos" },
    });
    expect((await clearThreadCart(prisma, { threadId: "thread-1" })).items).toEqual([]);
  });
});
