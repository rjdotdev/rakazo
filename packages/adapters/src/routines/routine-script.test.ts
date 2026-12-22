import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRoutineScript } from "./routine-script.js";

afterEach(() => vi.unstubAllEnvs());

const owner = { spaceId: "space", userId: "owner" };
const routine = { id: "routine", botId: "bot" };
const at = new Date();

type Saved = { code?: string; key?: string; replayed?: boolean; status?: string };

/** Runs newest first; `usage` lists each run's [total calls, measured calls, tokens]. */
function read(saved: Saved[], usage: Record<number, [number, number, number]> = {}) {
  // Availability only checks that the executable exists; nothing runs here.
  vi.stubEnv("CODE_MODE_DENO", process.execPath);
  vi.stubEnv("CODE_MODE_BOT_IDS", "");
  const findMany = vi.fn().mockResolvedValue(
    saved.map(({ status = "completed", key = "key", code = "return 1", replayed }, i) => ({
      id: `run-${i}`,
      status,
      createdAt: at,
      startedAt: at,
      task: { routineScript: JSON.stringify({ key, code, replayed }) },
    })),
  );
  const groupBy = vi.fn().mockResolvedValue(
    Object.entries(usage).map(([i, [calls, measured, tokens]]) => ({
      parentRunId: `run-${i}`,
      _count: { _all: calls, totalTokens: measured },
      _sum: { totalTokens: tokens },
    })),
  );
  const prisma = { run: { findMany }, usageRecord: { groupBy } } as unknown as PrismaClient;
  return { findMany, result: () => readRoutineScript(prisma, owner, routine) };
}

describe("reading a routine's saved script", () => {
  it("shows the owner's private script and its last replay", async () => {
    const { findMany, result } = read([{ replayed: true }]);
    expect(await result()).toEqual({
      code: "return 1",
      replay: { at: at.toISOString(), quiet: true },
    });
    expect(findMany.mock.calls[0]![0].where).toMatchObject({
      ...owner,
      thread: { userId: "owner", groupId: null },
    });
  });

  it("compares measured marked runs of the same script setup only", async () => {
    const { result } = read(
      [
        { replayed: true },
        { replayed: true }, // no model call: a real zero
        { replayed: true }, // unmeasured
        { replayed: false },
        { replayed: false }, // no usage rows
        {}, // saved before the marker
        { replayed: false, key: "older" },
      ],
      { 0: [1, 1, 300], 2: [2, 1, 50], 3: [2, 2, 100], 5: [1, 1, 9000], 6: [1, 1, 9000] },
    );
    expect((await result())?.tokens).toEqual({ writing: 100, replaying: 150, percent: 50 });
  });

  it("withholds a credential and drops a script the latest run did not keep", async () => {
    const code = `const token = "ghp_${"a1B2".repeat(10)}"`;
    expect((await read([{ code }]).result())?.code).toBeNull();
    expect(await read([{ status: "failed" }, {}]).result()).toBeUndefined();
  });

  it("shows nothing with Code Mode off", async () => {
    const { findMany, result } = read([{}]);
    vi.stubEnv("CODE_MODE_DENO", "");
    expect(await result()).toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });
});
