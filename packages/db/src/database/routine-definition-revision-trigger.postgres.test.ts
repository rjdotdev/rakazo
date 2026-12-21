import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb, Prisma } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("routine definition revision triggers (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const ids = {
    organizationId: `routine-rev-org-${suffix}`,
    spaceId: `routine-rev-space-${suffix}`,
    userId: `routine-rev-user-${suffix}`,
    botId: `routine-rev-bot-${suffix}`,
    threadId: `routine-rev-thread-${suffix}`,
    routineId: `routine-rev-routine-${suffix}`,
  };
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    await runAsSystem("test fixture", async () => {
      await prisma.organization.create({
        data: {
          id: ids.organizationId,
          name: "Org",
          slug: ids.organizationId,
          createdAt: new Date(),
        },
      });
      await prisma.space.create({
        data: { id: ids.spaceId, organizationId: ids.organizationId, name: "General" },
      });
      await prisma.user.create({
        data: {
          id: ids.userId,
          name: ids.userId,
          email: `${ids.userId}@rakazo.test`,
          emailVerified: false,
        },
      });
      await prisma.bot.create({
        data: {
          id: ids.botId,
          spaceId: ids.spaceId,
          userId: ids.userId,
          name: ids.botId,
          color: "#000",
        },
      });
      await prisma.thread.create({
        data: { id: ids.threadId, spaceId: ids.spaceId, botId: ids.botId, userId: ids.userId },
      });
      await prisma.routine.create({
        data: {
          id: ids.routineId,
          spaceId: ids.spaceId,
          botId: ids.botId,
          userId: ids.userId,
          name: "Backups",
          prompt: "Check the backups",
          crons: ["0 9 * * *"],
        },
      });
    });
  });

  afterAll(async () => {
    if (!db) return;
    await runAsSystem("test cleanup", async () => {
      await prisma.organization.deleteMany({ where: { id: ids.organizationId } });
      await prisma.user.deleteMany({ where: { id: ids.userId } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  async function revisionOf() {
    return runAsSystem(
      "read revision",
      async () =>
        (
          await prisma.routine.findUniqueOrThrow({
            where: { id: ids.routineId },
            select: { definitionRevision: true },
          })
        ).definitionRevision,
    );
  }

  async function updateAndDelta(data: Prisma.RoutineUpdateInput) {
    const before = await revisionOf();
    await runAsSystem("update routine", () =>
      prisma.routine.update({ where: { id: ids.routineId }, data }),
    );
    return (await revisionOf()) - before;
  }

  async function createRoutineRun(
    options: { retryOfRunId?: string; revision?: number | null } = {},
  ) {
    return runAsSystem("create routine run", async () => {
      const task = await prisma.task.create({
        data: {
          spaceId: ids.spaceId,
          botId: ids.botId,
          threadId: ids.threadId,
          userId: ids.userId,
          prompt: "Check the backups",
          status: "queued",
        },
      });
      return prisma.run.create({
        data: {
          spaceId: ids.spaceId,
          botId: ids.botId,
          threadId: ids.threadId,
          taskId: task.id,
          userId: ids.userId,
          status: "queued",
          trigger: "routine",
          routineId: ids.routineId,
          ...(options.retryOfRunId ? { retryOfRunId: options.retryOfRunId } : {}),
          ...(options.revision !== undefined
            ? { routineDefinitionRevision: options.revision }
            : {}),
        },
        select: { id: true, routineDefinitionRevision: true },
      });
    });
  }

  it.each<[string, Prisma.RoutineUpdateInput]>([
    ["rememberItems", { rememberItems: true }],
    ["crons", { crons: ["30 9 * * *"] }],
    ["webhookEnabled", { webhookEnabled: true }],
    ["githubEnabled", { githubEnabled: true }],
    ["messageProvider", { messageProvider: "slack" }],
    ["emailSenders", { emailSenders: "alerts@example.com" }],
    ["spaceEvents", { spaceEvents: ["issue.created"] }],
    ["endsAt", { endsAt: new Date("2027-06-01T00:00:00.000Z") }],
    ["prompt", { prompt: "Check backups and report drift" }],
    ["watch", { watch: { kind: "http", url: "https://example.com" } }],
    ["modelProvider", { modelProvider: "openai" }],
    ["modelId", { modelId: "gpt-5" }],
    ["thinkingLevel", { thinkingLevel: "high" }],
    ["timezone", { timezone: "America/Los_Angeles" }],
    ["eventFilters", { eventFilters: { webhook: { contains: "prod" } } }],
    ["inChat", { inChat: true }],
  ])("bumps definitionRevision when %s changes", async (_label, data) => {
    expect(await updateAndDelta(data)).toBe(1);
  });

  it("bumps definitionRevision on edit and revert", async () => {
    await runAsSystem("reset prompt", () =>
      prisma.routine.update({
        where: { id: ids.routineId },
        data: { prompt: "Original prompt" },
      }),
    );
    const start = await revisionOf();
    expect(await updateAndDelta({ prompt: "Edited prompt" })).toBe(1);
    expect(await updateAndDelta({ prompt: "Original prompt" })).toBe(1);
    expect(await revisionOf()).toBe(start + 2);
  });

  it("does not bump on scheduler timestamps, active toggles, or cosmetic name edits", async () => {
    await runAsSystem("clear owner computer approval", () =>
      prisma.routine.update({
        where: { id: ids.routineId },
        data: { inChat: false, watch: Prisma.DbNull, computerPromptHash: null },
      }),
    );
    expect(
      await updateAndDelta({
        lastRunAt: new Date("2026-12-20T12:00:00.000Z"),
        nextRunAt: new Date("2026-12-21T09:00:00.000Z"),
        watchState: { cursor: "abc" },
        accountFailures: 2,
        active: false,
        name: "Renamed backups",
      }),
    ).toBe(0);
  });

  it("bumps when a name edit clears computerPromptHash via the earlier clear trigger", async () => {
    await runAsSystem("approve owner computer", () =>
      prisma.routine.update({
        where: { id: ids.routineId },
        data: { inChat: false, watch: Prisma.DbNull, computerPromptHash: "approved" },
      }),
    );
    expect(await updateAndDelta({ name: "Renamed approved backups" })).toBe(1);
    const row = await runAsSystem("read hash", () =>
      prisma.routine.findUniqueOrThrow({
        where: { id: ids.routineId },
        select: { computerPromptHash: true },
      }),
    );
    expect(row.computerPromptHash).toBeNull();
  });

  it("snapshots live revision on fresh runs and inherits source revision (including NULL) on retries", async () => {
    const revBefore = await revisionOf();
    const fresh = await createRoutineRun();
    expect(fresh.routineDefinitionRevision).toBe(revBefore);

    const legacy = await runAsSystem("create legacy run", async () => {
      const task = await prisma.task.create({
        data: {
          spaceId: ids.spaceId,
          botId: ids.botId,
          threadId: ids.threadId,
          userId: ids.userId,
          prompt: "Legacy prompt",
          status: "queued",
        },
      });
      // Bypass trigger by clearing after insert to simulate a pre-migration row.
      const created = await prisma.run.create({
        data: {
          spaceId: ids.spaceId,
          botId: ids.botId,
          threadId: ids.threadId,
          taskId: task.id,
          userId: ids.userId,
          status: "failed",
          trigger: "routine",
          routineId: ids.routineId,
        },
        select: { id: true },
      });
      await prisma.run.update({
        where: { id: created.id },
        data: { routineDefinitionRevision: null },
      });
      return created;
    });

    await updateAndDelta({ prompt: "Edited after runs queued" });

    const retryOfFresh = await createRoutineRun({ retryOfRunId: fresh.id });
    expect(retryOfFresh.routineDefinitionRevision).toBe(revBefore);

    const retryOfLegacy = await createRoutineRun({ retryOfRunId: legacy.id });
    expect(retryOfLegacy.routineDefinitionRevision).toBeNull();
  });
});
