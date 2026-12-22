import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRoutineScript } from "./routine-script.js";

afterEach(() => vi.unstubAllEnvs());

const owner = { spaceId: "space", userId: "owner" };
const routine = { id: "routine", botId: "bot" };
const at = new Date();

function read(code: string, status = "completed") {
  // Availability only checks that the executable exists; nothing runs here.
  vi.stubEnv("CODE_MODE_DENO", process.execPath);
  vi.stubEnv("CODE_MODE_BOT_IDS", "");
  const findFirst = vi.fn().mockResolvedValue({
    id: "run",
    status,
    createdAt: at,
    startedAt: at,
    task: {
      createdAt: at,
      routineScript: JSON.stringify({ key: "key", code }),
      codeModeActivity: JSON.stringify([
        {
          runId: "run",
          source: code,
          replay: true,
          outcome: "quiet",
          durationMs: 1,
          inputBytes: 0,
          outputBytes: 0,
          calls: [],
        },
      ]),
    },
  });
  const prisma = { run: { findFirst } } as unknown as PrismaClient;
  return { findFirst, result: () => readRoutineScript(prisma, owner, routine) };
}

describe("reading a routine's saved script", () => {
  it("shows the owner's private script and its last replay", async () => {
    const { findFirst, result } = read("return 1");
    expect(await result()).toEqual({
      code: "return 1",
      replay: { at: at.toISOString(), quiet: true },
    });
    expect(findFirst.mock.calls[0]![0].where).toMatchObject({
      ...owner,
      thread: { userId: "owner", groupId: null },
    });
  });

  it("withholds a credential and drops a script the latest run did not keep", async () => {
    expect((await read(`const token = "ghp_${"a1B2".repeat(10)}"`).result())?.code).toBeNull();
    expect(await read("return 1", "failed").result()).toBeUndefined();
  });

  it("shows nothing with Code Mode off", async () => {
    const { findFirst, result } = read("return 1");
    vi.stubEnv("CODE_MODE_DENO", "");
    expect(await result()).toBeUndefined();
    expect(findFirst).not.toHaveBeenCalled();
  });
});
