import { PHONE_DNC_MAX_LIST } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { accountPreferencesChangesScope } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { TelephonyEmulator } from "../providers/telephony/emulator/telephony-emulator.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
import { refusalCode } from "../runs/turn/tool-refusal.js";
import { fakeJobs, PHONE_CALL_INPUT } from "./phone-call.test-support.js";
import { PhoneCallService } from "./phone-call-service.js";
import {
  addDoNotCall,
  listDoNotCall,
  normalizeDoNotCallNumber,
  removeDoNotCall,
} from "./phone-do-not-call.js";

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

  const phoneDoNotCall = {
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
  };

  const phoneCallUpdates: Array<{ where: unknown; data: unknown }> = [];
  const prisma = {
    phoneDoNotCall,
    phoneCall: {
      findUnique: async () => null,
      count: async () => 0,
      updateMany: async (args: { where: unknown; data: unknown }) => {
        phoneCallUpdates.push(args);
        return { count: 1 };
      },
      update: async (args: { where: unknown; data: unknown }) => {
        phoneCallUpdates.push(args);
        return {};
      },
    },
    phoneLine: {
      findUnique: async () => null,
      count: async () => 0,
    },
  } as unknown as PrismaClient;

  return { prisma, rows, phoneCallUpdates };
}

describe("Do Not Call normalization and store", () => {
  it("normalizes North American numbers to canonical E.164 and rejects invalid inputs", () => {
    expect(normalizeDoNotCallNumber("(415) 555-0100")).toBe("+14155550100");
    expect(normalizeDoNotCallNumber("1-800-555-0199")).toBe("+18005550199");
    expect(() => normalizeDoNotCallNumber("911")).toThrow(ClientError);
    expect(() => normalizeDoNotCallNumber("+44 20 7946 0958")).toThrow(ClientError);
  });

  it("adds, deduplicates, preserves callee_opt_out, lists, and removes idempotently", async () => {
    const { prisma } = fakeDncPrisma();
    const publishSpaceChange = vi.fn(async () => undefined);
    const events = { publishSpaceChange };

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

    // Same number in another format upgrades source to callee_opt_out without creating a duplicate.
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

    // Re-adding manually keeps callee_opt_out sticky.
    const reAdded = await addDoNotCall(
      prisma,
      { userId: "u1", number: "+14155550100", label: "Bistro", source: "manual" },
      events,
    );
    expect(reAdded.source).toBe("callee_opt_out");
    expect(reAdded.label).toBe("Bistro");

    const listed = await listDoNotCall(prisma, "u1");
    expect(listed).toHaveLength(1);
    expect(await listDoNotCall(prisma, "u2")).toEqual([]);

    publishSpaceChange.mockClear();
    expect(await removeDoNotCall(prisma, "u1", "(415) 555-0100", events)).toEqual({
      removed: true,
    });
    expect(publishSpaceChange).toHaveBeenCalledOnce();

    publishSpaceChange.mockClear();
    expect(await removeDoNotCall(prisma, "u1", "+14155550100", events)).toEqual({
      removed: false,
    });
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
    expect(optOut.number).toBe("+12125550199");
    expect(optOut.source).toBe("callee_opt_out");
  });
});

describe("pre-dial Do Not Call enforcement", () => {
  it("refuses blocked numbers in preparePlaceCall and PhoneCallService.place without buying a line or dialing", async () => {
    const { prisma } = fakeDncPrisma();
    const telephony = new TelephonyEmulator();
    const buy = vi.spyOn(telephony, "buyNumber");
    const dial = vi.spyOn(telephony, "placeCall");
    const service = new PhoneCallService({
      prisma,
      events: { notify: vi.fn(async () => undefined) },
      jobs: fakeJobs(),
      telephony,
      providerId: "emulator",
      publicOrigin: "http://127.0.0.1:3110",
      limits: { maxNumbers: 10, dailyCalls: 10, maxCallMinutes: 5 },
    });

    await addDoNotCall(prisma, {
      userId: "u1",
      number: "(415) 555-0100",
      source: "callee_opt_out",
      reason: "Stop calling me",
    });

    const prepared = await preparePlaceCall(
      { deps: { phoneCalls: service }, run: { userId: "u1" } } as unknown as RunContext,
      { ...PHONE_CALL_INPUT, to: "415.555.0100" },
    );
    expect("error" in prepared).toBe(true);
    if ("error" in prepared) {
      expect(prepared.error).toContain("(415) 555-0100");
      expect(prepared.error).toContain("that person asked not to be called");
      expect(refusalCode(prepared)).toBe("place_call_do_not_call");
    }

    const placed = await service.place(
      { id: "run-1", spaceId: "s1", userId: "u1", botId: "b1", threadId: "t1" },
      { ...PHONE_CALL_INPUT, to: "(415) 555-0100" },
      "effect-blocked",
      {},
    );
    expect("error" in placed).toBe(true);
    if ("error" in placed) {
      expect(placed.error).toContain("Do Not Call");
      expect(refusalCode(placed)).toBe("place_call_do_not_call");
    }
    expect(buy).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });

  it("recordOptOut stores the number and marks the live call endReason as do_not_call", async () => {
    const { prisma, phoneCallUpdates } = fakeDncPrisma();
    const publishSpaceChange = vi.fn(async () => undefined);
    const service = new PhoneCallService({
      prisma,
      events: { notify: vi.fn(async () => undefined), publishSpaceChange },
      jobs: fakeJobs(),
      telephony: new TelephonyEmulator(),
      providerId: "emulator",
      publicOrigin: "http://127.0.0.1:3110",
      limits: { maxNumbers: 10, dailyCalls: 10, maxCallMinutes: 5 },
    });

    const saved = await service.recordOptOut(
      { id: "call-1", userId: "u1", toNumber: "+14155550100", toLabel: "Corner Bistro" },
      { reason: "Stop calling me", outcome: "Recipient opted out." },
    );
    expect(saved).toMatchObject({
      number: "+14155550100",
      label: "Corner Bistro",
      source: "callee_opt_out",
      reason: "Stop calling me",
      callId: "call-1",
    });
    expect(phoneCallUpdates).toContainEqual({
      where: { id: "call-1", status: { not: "ended" }, endReason: null },
      data: { endReason: "do_not_call" },
    });
    expect(publishSpaceChange).toHaveBeenCalledWith(
      accountPreferencesChangesScope("u1"),
      "preferences",
    );
  });
});
