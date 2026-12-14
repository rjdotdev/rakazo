import { PHONE_DNC_MAX_LIST } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { accountPreferencesChangesScope } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import { preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
import { refusalCode } from "../runs/turn/tool-refusal.js";
import { PHONE_CALL_INPUT } from "./phone-call.test-support.js";
import { PhoneCallService } from "./phone-call-service.js";
import { addDoNotCall, listDoNotCall, removeDoNotCall } from "./phone-do-not-call.js";

type StoredRow = {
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

function fakeDncPrisma() {
  const rows: StoredRow[] = [];
  let seq = 1;
  const find = (userId: string, number: string) =>
    rows.find((row) => row.userId === userId && row.number === number) ?? null;

  const prisma = {
    phoneDoNotCall: {
      findUnique: async ({
        where,
      }: {
        where: { userId_number: { userId: string; number: string } };
      }) => find(where.userId_number.userId, where.userId_number.number),
      findMany: async ({ where, take }: { where: { userId: string }; take?: number }) =>
        rows
          .filter((row) => row.userId === where.userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .slice(0, take),
      count: async ({ where }: { where: { userId: string } }) =>
        rows.filter((row) => row.userId === where.userId).length,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { userId_number: { userId: string; number: string } };
        create: Omit<StoredRow, "id" | "createdAt" | "updatedAt">;
        update: Partial<StoredRow>;
      }) => {
        const existing = find(where.userId_number.userId, where.userId_number.number);
        const now = new Date(Date.now() + seq);
        if (existing) {
          Object.assign(existing, update, { updatedAt: now });
          return existing;
        }
        const created: StoredRow = {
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
  } as unknown as PrismaClient;

  return { prisma, rows };
}

describe("Do Not Call store", () => {
  it("adds, deduplicates, keeps callee_opt_out sticky, signals changes, and removes idempotently", async () => {
    const { prisma } = fakeDncPrisma();
    const publishSpaceChange = vi.fn(async () => undefined);
    const events = { publishSpaceChange };

    await expect(
      addDoNotCall(prisma, { userId: "u1", number: "911", source: "manual" }),
    ).rejects.toBeInstanceOf(ClientError);

    const first = await addDoNotCall(
      prisma,
      { userId: "u1", number: "(415) 555-0100", label: "Corner Bistro", source: "manual" },
      events,
    );
    expect(first).toMatchObject({
      number: "+14155550100",
      label: "Corner Bistro",
      source: "manual",
    });
    expect(publishSpaceChange).toHaveBeenCalledWith(
      accountPreferencesChangesScope("u1"),
      "preferences",
    );

    const optedOut = await addDoNotCall(
      prisma,
      {
        userId: "u1",
        number: "1-415-555-0100",
        source: "callee_opt_out",
        reason: "Stop calling me",
        callId: "call-1",
      },
      events,
    );
    expect(optedOut.id).toBe(first.id);
    expect(optedOut).toMatchObject({
      number: "+14155550100",
      label: "Corner Bistro",
      source: "callee_opt_out",
      reason: "Stop calling me",
      callId: "call-1",
    });

    const reAdded = await addDoNotCall(
      prisma,
      { userId: "u1", number: "+14155550100", label: "Bistro", source: "manual" },
      events,
    );
    expect(reAdded.source).toBe("callee_opt_out");
    expect(reAdded.label).toBe("Bistro");

    expect(await listDoNotCall(prisma, "u1")).toHaveLength(1);
    expect(await listDoNotCall(prisma, "u2")).toEqual([]);

    publishSpaceChange.mockClear();
    expect(await removeDoNotCall(prisma, "u1", "(415) 555-0100", events)).toEqual({
      removed: true,
    });
    expect(publishSpaceChange).toHaveBeenCalledOnce();

    publishSpaceChange.mockClear();
    expect(await removeDoNotCall(prisma, "u1", "+14155550100", events)).toEqual({ removed: false });
    expect(publishSpaceChange).not.toHaveBeenCalled();
  });

  it("caps manual additions at PHONE_DNC_MAX_LIST while still recording callee opt-outs", async () => {
    const { prisma, rows } = fakeDncPrisma();
    const now = new Date();
    for (let i = 0; i < PHONE_DNC_MAX_LIST; i += 1) {
      rows.push({
        id: `seed-${i}`,
        userId: "u1",
        number: `+1415555${String(i).padStart(4, "0")}`,
        label: null,
        source: "manual",
        reason: null,
        callId: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    await expect(
      addDoNotCall(prisma, { userId: "u1", number: "+12125550199", source: "manual" }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    const optOut = await addDoNotCall(prisma, {
      userId: "u1",
      number: "+12125550199",
      source: "callee_opt_out",
      reason: "Stop calling me",
    });
    expect(optOut).toMatchObject({ number: "+12125550199", source: "callee_opt_out" });
  });

  it("refuses blocked numbers in preparePlaceCall before approval", async () => {
    const { prisma } = fakeDncPrisma();
    await addDoNotCall(prisma, {
      userId: "u1",
      number: "(415) 555-0100",
      source: "callee_opt_out",
      reason: "Stop calling me",
    });

    const phoneCalls = new PhoneCallService({ prisma } as never);
    const prepared = await preparePlaceCall(
      { deps: { phoneCalls }, run: { userId: "u1" } } as unknown as RunContext,
      { ...PHONE_CALL_INPUT, to: "415.555.0100" },
    );
    expect("error" in prepared).toBe(true);
    if ("error" in prepared) {
      expect(prepared.error).toContain("(415) 555-0100");
      expect(prepared.error).toContain("that person asked not to be called");
      expect(refusalCode(prepared)).toBe("place_call_do_not_call");
    }
  });
});
