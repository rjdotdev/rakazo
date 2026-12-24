import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkSoonerFromTool } from "./check-sooner.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describePostgres("bringing a routine's next run forward (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `check-sooner-${randomUUID()}@rakazo.test`;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const { userId, spaceId, botId, threadId } = await runAsSystem("check sooner fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    identity = { userId, spaceId, botId, threadId };
  });

  afterAll(async () => {
    if (identity) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: identity.spaceId } });
      await system.user.deleteMany({ where: { id: identity.userId } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function fixture(data: Partial<Prisma.RoutineUncheckedCreateInput> = {}) {
    const nextRunAt = new Date(Date.now() + DAY);
    const routine = await system.routine.create({
      data: {
        ...identity,
        name: "Track order 7",
        prompt: "fixture",
        crons: ["0 9 * * *"],
        active: true,
        nextRunAt,
        endsAt: new Date(Date.now() + 14 * DAY),
        ...data,
      },
    });
    const enqueueIn = vi.fn(async (_tx: unknown, _job: { availableAt?: Date }) => undefined);
    const deps = {
      prisma: system,
      jobs: { enqueueIn },
      events: {},
    } as unknown as Parameters<typeof checkSoonerFromTool>[0];
    const run = { ...identity, routineId: routine.id, trigger: "routine" };
    const read = () => system.routine.findUniqueOrThrow({ where: { id: routine.id } });
    return { routine, deps, run, enqueueIn, read };
  }

  it("moves only the next run, once, and never later", async () => {
    const { routine, deps, run, enqueueIn, read } = await fixture();
    const before = Date.now();
    await expect(checkSoonerFromTool(deps, run, 60)).resolves.toMatchObject({ ok: true });
    const moved = await read();
    expect(moved.nextRunAt!.getTime()).toBeGreaterThanOrEqual(before + 60 * MINUTE);
    expect(moved.nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);
    expect(moved).toEqual({
      ...routine,
      nextRunAt: moved.nextRunAt,
      updatedAt: moved.updatedAt,
    });
    expect(enqueueIn.mock.calls[0]?.[1].availableAt).toEqual(moved.nextRunAt);

    await expect(checkSoonerFromTool(deps, run, 60)).resolves.toMatchObject({ ok: true });
    await expect(checkSoonerFromTool(deps, run, 600)).resolves.toMatchObject({ ok: true });
    expect((await read()).nextRunAt).toEqual(moved.nextRunAt);
    expect(enqueueIn).toHaveBeenCalledTimes(1);
  });

  it.each([59, 0, -60, 90.5, Number.NaN, "60", undefined])(
    "refuses %s minutes",
    async (minutes) => {
      const { routine, deps, run, read } = await fixture();
      await expect(checkSoonerFromTool(deps, run, minutes)).resolves.toHaveProperty("error");
      expect((await read()).nextRunAt).toEqual(routine.nextRunAt);
    },
  );

  it("refuses any run but the routine's own, for its current owner", async () => {
    const { routine, deps, run, read } = await fixture();
    for (const other of [
      { ...run, trigger: "user" },
      { ...run, routineId: null },
      { ...run, userId: "someone-else" },
      { ...run, spaceId: "another-space" },
      { ...run, botId: "another-bot" },
    ])
      await expect(checkSoonerFromTool(deps, other, 60)).resolves.toHaveProperty("error");
    expect((await read()).nextRunAt).toEqual(routine.nextRunAt);
  });

  it.each([
    ["paused", { active: false }],
    ["on its last run before its end", { nextRunAt: null }],
    ["watching for changes", { crons: [], watch: { kind: "url", everyMinutes: 1440 } }],
    ["started only by events", { crons: [], nextRunAt: null }],
  ])("refuses a routine %s", async (_, data) => {
    const { routine, deps, run, read } = await fixture(data);
    await expect(checkSoonerFromTool(deps, run, 60)).resolves.toHaveProperty("error");
    expect((await read()).nextRunAt).toEqual(routine.nextRunAt);
  });

  it("leaves a schedule the owner changed meanwhile as they set it", async () => {
    const { routine, deps, run, enqueueIn, read } = await fixture();
    const edited = new Date(Date.now() + 2 * DAY);
    const transaction = system.$transaction.bind(system);
    const racing = new Proxy(system, {
      get: (target, key) =>
        key === "$transaction"
          ? async (work: Parameters<typeof transaction>[0]) => {
              await system.routine.update({
                where: { id: routine.id },
                data: { nextRunAt: edited },
              });
              return transaction(work);
            }
          : Reflect.get(target, key),
    });
    await expect(checkSoonerFromTool({ ...deps, prisma: racing }, run, 60)).resolves.toHaveProperty(
      "error",
    );
    expect((await read()).nextRunAt).toEqual(edited);
    expect(enqueueIn).not.toHaveBeenCalled();
  });
});
