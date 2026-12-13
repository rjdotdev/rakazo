import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { accountPreferencesChangesScope } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

type Row = {
  id: string;
  userId: string;
  number: string;
  label: string | null;
  source: string;
  reason: string | null;
  callId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function setup() {
  const rows: Row[] = [];
  let seq = 1;
  const find = (userId: string, number: string) =>
    rows.find((row) => row.userId === userId && row.number === number) ?? null;

  const publishSpaceChange = vi.fn(async () => undefined);
  const deps = {
    prisma: {
      phoneDoNotCall: {
        findUnique: async ({
          where,
        }: {
          where: { userId_number: { userId: string; number: string } };
        }) => find(where.userId_number.userId, where.userId_number.number),
        findMany: async ({ where, take }: { where: { userId: string }; take?: number }) =>
          rows
            .filter((row) => row.userId === where.userId)
            .sort(
              (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
            )
            .slice(0, take),
        count: async ({ where }: { where: { userId: string } }) =>
          rows.filter((row) => row.userId === where.userId).length,
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { userId_number: { userId: string; number: string } };
          create: Omit<Row, "id" | "createdAt" | "updatedAt">;
          update: Partial<Row>;
        }) => {
          const existing = find(where.userId_number.userId, where.userId_number.number);
          const now = new Date(Date.now() + seq);
          if (existing) {
            Object.assign(existing, update, { updatedAt: now });
            return existing;
          }
          const created: Row = {
            id: `dnc-${seq++}`,
            ...create,
            createdAt: now,
            updatedAt: now,
          };
          rows.push(created);
          return created;
        },
        deleteMany: async ({ where }: { where: { userId: string; number: string } }) => {
          const before = rows.length;
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (rows[i]!.userId === where.userId && rows[i]!.number === where.number) {
              rows.splice(i, 1);
            }
          }
          return { count: before - rows.length };
        },
      },
      space: { findUnique: async () => null },
    } as unknown as PrismaClient,
    events: { publishSpaceChange },
    env: {
      defaultProvider: "fake",
      defaultModel: "fake-model",
      sandboxProvider: "fake",
    },
  } as unknown as RouterDeps;

  const router = createRouter(deps);
  const clientFor = (actor: Actor) =>
    createRouterClient(router, {
      context: { actor } as never,
    }).phoneCalls;

  return { clientFor, publishSpaceChange };
}

describe("phoneCalls Do Not Call routes", () => {
  const alice: Actor = {
    userId: "alice",
    spaceId: "space-a",
    email: "a@example.test",
    isDeploymentOwner: false,
  };
  const bob: Actor = {
    userId: "bob",
    spaceId: "space-b",
    email: "b@example.test",
    isDeploymentOwner: false,
  };

  it("adds, lists, isolates per user, and removes numbers even when telephony is unconfigured", async () => {
    const { clientFor, publishSpaceChange } = setup();
    const aliceClient = clientFor(alice);
    const bobClient = clientFor(bob);

    const added = await aliceClient.doNotCallAdd({
      number: "(800) 555-0199",
      label: "Acme Support",
    });
    expect(added).toMatchObject({
      number: "+18005550199",
      label: "Acme Support",
      source: "manual",
    });
    expect(publishSpaceChange).toHaveBeenCalledWith(
      accountPreferencesChangesScope("alice"),
      "preferences",
    );

    expect(await aliceClient.doNotCallList()).toHaveLength(1);
    expect(await bobClient.doNotCallList()).toEqual([]);

    expect(await aliceClient.doNotCallRemove({ number: "1-800-555-0199" })).toEqual({
      removed: true,
    });
    expect(await aliceClient.doNotCallList()).toEqual([]);
  });

  it("rejects invalid phone numbers with BAD_REQUEST", async () => {
    const { clientFor } = setup();
    await expect(clientFor(alice).doNotCallAdd({ number: "911" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
