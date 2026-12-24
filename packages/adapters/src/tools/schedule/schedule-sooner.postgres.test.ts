import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cancelScheduleFromTool, scheduleCreateError } from "../schedule-tools.js";
import { runRoutineSooner } from "./schedule-sooner.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describePostgres("bringing a routine's next run forward (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `schedule-sooner-${randomUUID()}@rakazo.test`;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const { userId, spaceId, botId, threadId } = await runAsSystem("schedule sooner fixture", () =>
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
    } as unknown as Parameters<typeof runRoutineSooner>[0];
    const run = { ...identity, routineId: routine.id, trigger: "routine" };
    const read = () => system.routine.findUniqueOrThrow({ where: { id: routine.id } });
    return { routine, deps, run, enqueueIn, read };
  }

  it("moves only the next run, once, and never later", async () => {
    const { routine, deps, run, enqueueIn, read } = await fixture();
    const before = Date.now();
    await expect(runRoutineSooner(deps, run, 60)).resolves.toMatchObject({ ok: true });
    const moved = await read();
    expect(moved.nextRunAt!.getTime()).toBeGreaterThanOrEqual(before + 60 * MINUTE);
    expect(moved.nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);
    expect(moved).toEqual({
      ...routine,
      nextRunAt: moved.nextRunAt,
      updatedAt: moved.updatedAt,
    });
    expect(enqueueIn.mock.calls[0]?.[1].availableAt).toEqual(moved.nextRunAt);

    await expect(runRoutineSooner(deps, run, 60)).resolves.toMatchObject({ ok: true });
    await expect(runRoutineSooner(deps, run, 600)).resolves.toMatchObject({ ok: true });
    expect((await read()).nextRunAt).toEqual(moved.nextRunAt);
    expect(enqueueIn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [5, 60],
    [90, 90],
  ])("treats %s minutes as %s", async (asked, used) => {
    const { deps, run, read } = await fixture();
    const before = Date.now();
    await runRoutineSooner(deps, run, asked);
    const next = (await read()).nextRunAt!.getTime();
    expect(next).toBeGreaterThanOrEqual(before + used * MINUTE);
    expect(next).toBeLessThanOrEqual(Date.now() + used * MINUTE);
  });

  it("refuses any run but the routine's own, for its current owner", async () => {
    const { routine, deps, run, read } = await fixture();
    for (const other of [
      { ...run, trigger: "user" },
      { ...run, routineId: null },
      { ...run, userId: "someone-else" },
      { ...run, spaceId: "another-space" },
      { ...run, botId: "another-bot" },
    ])
      await expect(runRoutineSooner(deps, other, 60)).resolves.toHaveProperty("error");
    expect((await read()).nextRunAt).toEqual(routine.nextRunAt);
  });

  it.each([
    ["paused", { active: false }],
    ["on its last run before its end", { nextRunAt: null }],
    ["watching for changes", { crons: [], watch: { kind: "url", everyMinutes: 1440 } }],
    ["every two days, whose later runs would all move", { crons: ["0 0 */2 * *"] }],
    ["started only by events", { crons: [], nextRunAt: null }],
  ])("refuses a routine %s", async (_, data) => {
    const { routine, deps, run, read } = await fixture(data);
    await expect(runRoutineSooner(deps, run, 60)).resolves.toHaveProperty("error");
    expect((await read()).nextRunAt).toEqual(routine.nextRunAt);
  });

  it("lets a routine that cancelled itself be replaced under its name in the same run", async () => {
    const { routine } = await fixture({ name: "Weekly digest", endsAt: null });
    const deps = {
      prisma: system,
      jobs: { cancel: vi.fn() },
      events: {},
    } as unknown as Parameters<typeof cancelScheduleFromTool>[0];
    const replace = () =>
      scheduleCreateError(deps, {
        ...identity,
        name: routine.name,
        prompt: "fixture",
        inChat: false,
        sendToMessagingApp: undefined,
        timezone: "UTC",
        schedule: { every: 7, unit: "days" },
        on: undefined,
        endAt: undefined,
      });
    await expect(replace()).resolves.toContain("already scheduled");
    await cancelScheduleFromTool(deps, {
      ...identity,
      ownRoutineId: routine.id,
      name: routine.name,
    });
    await expect(replace()).resolves.toBeUndefined();
  });
});
