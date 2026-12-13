import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { runShoppingCartTool } from "./shopping-cart.js";

function makeContext(secrets: string[] = []) {
  let seq = 0;
  let rows: Array<{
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
  }> = [];

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "thread-1" }]),
    threadCartItem: {
      findMany: vi.fn(async () => [...rows]),
      findUnique: vi.fn(
        async ({ where }: { where: { threadId_itemKey: { itemKey: string } } }) =>
          rows.find((row) => row.itemKey === where.threadId_itemKey.itemKey) ?? null,
      ),
      count: vi.fn(async () => rows.length),
      create: vi.fn(async ({ data }: { data: (typeof rows)[number] }) => {
        seq += 1;
        const now = new Date(Date.UTC(2026, 11, 13, 0, 0, seq));
        const created = { ...data, id: `cart-${seq}`, createdAt: now, updatedAt: now };
        rows.push(created);
        return created;
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<(typeof rows)[number]>;
        }) => {
          const row = rows.find((entry) => entry.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: { quantity: number } }) => {
          const row = rows.find((entry) => entry.id === where.id);
          if (!row) return { count: 0 };
          row.quantity = data.quantity;
          return { count: 1 };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { id?: string } }) => {
        const before = rows.length;
        rows = rows.filter((entry) => !(where.id === undefined || entry.id === where.id));
        return { count: before - rows.length };
      }),
    },
  };

  const publishSpaceChange = vi.fn(async () => undefined);
  const ctx = {
    run: { spaceId: "space-1", threadId: "thread-1" },
    deps: {
      prisma: {
        $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
        threadCartItem: tx.threadCartItem,
      },
      events: { publishSpaceChange },
    },
    secrets,
  } as unknown as RunContext;

  const invoke = (args: Record<string, unknown>) =>
    runShoppingCartTool(ctx, {
      name: "shopping_cart",
      args,
      finish: (value: unknown) => value,
    } as unknown as ToolCall);

  return { invoke, publishSpaceChange };
}

describe("shopping_cart tool", () => {
  it("adds, views grouped across stores, updates, removes, clears, and publishes space changes", async () => {
    const { invoke, publishSpaceChange } = makeContext();

    const added1 = (await invoke({
      action: "add",
      title: "Trail tumbler",
      store: "Trail Supply",
      price: "$24.00",
      href: "https://trailsupply.example.test/tumbler",
      quantity: 2,
    })) as Record<string, unknown>;
    expect(added1).toMatchObject({
      totalQuantity: 2,
      storeCount: 1,
      estimatedTotal: "$48.00",
    });

    await invoke({
      action: "add",
      title: "Metro mug",
      store: "Metro Goods",
      price: "$30.00",
      href: "https://metrogoods.example.test/mug",
    });

    const viewed = (await invoke({ action: "view" })) as {
      totalQuantity: number;
      storeCount: number;
      estimatedTotal: string;
      stores: Array<{ store: string; subtotal: string; items: Array<{ itemId: string }> }>;
    };
    expect(viewed.totalQuantity).toBe(3);
    expect(viewed.storeCount).toBe(2);
    expect(viewed.estimatedTotal).toBe("$78.00");
    expect(viewed.stores.map((s) => [s.store, s.subtotal])).toEqual([
      ["Trail Supply", "$48.00"],
      ["Metro Goods", "$30.00"],
    ]);

    const firstId = viewed.stores[0]!.items[0]!.itemId;
    const removed = (await invoke({ action: "remove", itemId: firstId })) as {
      totalQuantity: number;
      storeCount: number;
    };
    expect(removed.totalQuantity).toBe(1);
    expect(removed.storeCount).toBe(1);

    const cleared = (await invoke({ action: "clear" })) as { totalQuantity: number };
    expect(cleared.totalQuantity).toBe(0);
    // 4 mutating calls (add, add, remove, clear) each publish a content-free "cart" signal.
    expect(publishSpaceChange).toHaveBeenCalledTimes(4);
    expect(publishSpaceChange).toHaveBeenCalledWith("space-1", "cart");
  });

  it("refuses unsafe URLs and URLs carrying run secrets", async () => {
    const { invoke, publishSpaceChange } = makeContext(["TOP_SECRET_TOKEN"]);

    const unsafe = await invoke({
      action: "add",
      title: "Sneaky item",
      href: "https://shop.example.test/item?key=TOP_SECRET_TOKEN",
    });
    expect(unsafe).toMatchObject({ error: expect.stringContaining("HTTPS") });
    expect(publishSpaceChange).not.toHaveBeenCalled();
  });
});
