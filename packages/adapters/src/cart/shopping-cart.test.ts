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
    checkoutStatus: string;
    checkoutId: string | null;
    checkoutStartedAt: Date | null;
    paidAt: Date | null;
    paidCheckoutId: string | null;
    expiresAt: Date;
    addedByUserId: string | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  const matches = (row: (typeof rows)[number], where: Record<string, unknown>) => {
    if (where.threadId && row.threadId !== where.threadId) return false;
    if (typeof where.id === "string" && row.id !== where.id) return false;
    if (
      where.id &&
      typeof where.id === "object" &&
      "in" in where.id &&
      !(where.id.in as string[]).includes(row.id)
    )
      return false;
    if (where.paidAt === null && row.paidAt !== null) return false;
    if (
      where.paidAt &&
      typeof where.paidAt === "object" &&
      "not" in where.paidAt &&
      row.paidAt === null
    )
      return false;
    if (where.paidCheckoutId && row.paidCheckoutId !== where.paidCheckoutId) return false;
    if (
      where.checkoutStatus &&
      typeof where.checkoutStatus === "object" &&
      "in" in where.checkoutStatus &&
      !(where.checkoutStatus.in as string[]).includes(row.checkoutStatus)
    )
      return false;
    if (where.expiresAt && typeof where.expiresAt === "object") {
      const cond = where.expiresAt as { gt?: Date; lte?: Date };
      if (cond.gt && !(row.expiresAt > cond.gt)) return false;
      if (cond.lte && !(row.expiresAt <= cond.lte)) return false;
    }
    return true;
  };

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "thread-1" }]),
    threadCartItem: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((row) => matches(row, where)),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { threadId_itemKey: { itemKey: string } } }) =>
          rows.find((row) => row.itemKey === where.threadId_itemKey.itemKey) ?? null,
      ),
      count: vi.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.filter((row) => matches(row, where)).length,
      ),
      create: vi.fn(async ({ data }: { data: Partial<(typeof rows)[number]> }) => {
        seq += 1;
        const now = new Date(Date.UTC(2026, 11, 13, 0, 0, seq));
        const created = {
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
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Partial<(typeof rows)[number]>;
        }) => {
          const matched = rows.filter((entry) => matches(entry, where));
          for (const row of matched) Object.assign(row, data);
          return { count: matched.length };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = rows.length;
        rows = rows.filter((entry) => !matches(entry, where));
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
  it("supports multi-store view, needs_input status, paid-line completion without double-buy, and cancel_checkout", async () => {
    const { invoke, publishSpaceChange } = makeContext();

    await invoke({
      action: "add",
      title: "Trail tumbler",
      store: "Trail Supply",
      price: "$24.00",
      href: "https://trailsupply.example.test/tumbler",
      quantity: 2,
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
      checkoutActive: boolean;
      needsInput: boolean;
      stores: Array<{
        store: string;
        subtotal: string;
        items: Array<{ itemId: string; checkoutStatus: string }>;
      }>;
    };
    expect(viewed.totalQuantity).toBe(3);
    expect(viewed.storeCount).toBe(2);
    expect(viewed.estimatedTotal).toBe("$78.00");
    expect(viewed.checkoutActive).toBe(false);

    const trailId = viewed.stores[0]!.items[0]!.itemId;
    const metroId = viewed.stores[1]!.items[0]!.itemId;

    // Mark Metro Goods line as needing user input.
    const waiting = (await invoke({
      action: "set_checkout_status",
      checkoutStatus: "needs_input",
      itemIds: [metroId],
    })) as { checkoutActive: boolean; needsInput: boolean };
    expect(waiting.checkoutActive).toBe(true);
    expect(waiting.needsInput).toBe(true);

    // Complete Trail Supply line — clears from active cart, second attempt flags alreadyPaidIds.
    const completed = (await invoke({
      action: "complete_items",
      itemIds: [trailId],
    })) as { completedIds: string[]; totalQuantity: number; storeCount: number };
    expect(completed.completedIds).toEqual([trailId]);
    expect(completed.totalQuantity).toBe(1);
    expect(completed.storeCount).toBe(1);

    const repeatComplete = (await invoke({
      action: "complete_items",
      itemIds: [trailId],
    })) as { completedIds: string[]; alreadyPaidIds: string[] };
    expect(repeatComplete.completedIds).toEqual([]);
    expect(repeatComplete.alreadyPaidIds).toEqual([trailId]);

    // Cancel checkout resets remaining line back to idle.
    const cancelled = (await invoke({ action: "cancel_checkout" })) as {
      checkoutActive: boolean;
      needsInput: boolean;
    };
    expect(cancelled.checkoutActive).toBe(false);
    expect(cancelled.needsInput).toBe(false);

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
