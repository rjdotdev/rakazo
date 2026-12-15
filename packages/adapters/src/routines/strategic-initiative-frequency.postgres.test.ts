import { randomUUID } from "node:crypto";
import type { BotCheckInRules } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  checkInRulesColumn,
  commitBotUpdate,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { reconcileStrategicInitiatives } from "./strategic-initiative.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describePostgres("check-in frequency from a bot's check-in rules (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `check-in-rules-${randomUUID()}@rakazo.test`;
  const now = new Date("2026-11-20T12:00:00.000Z");

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const { userId, spaceId, botId, threadId } = await runAsSystem("check-in rules fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    identity = { userId, spaceId, botId, threadId };
    await system.scratchpadItem.create({
      data: {
        spaceId,
        botId,
        userId,
        title: "Renew the domain",
        updatedAt: new Date(now.getTime() - 30 * 24 * HOUR),
      },
    });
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

  /** Whether a sweep at `now` starts a check-in, given the rules and the last check-in's age. */
  async function checksIn(rules: BotCheckInRules | null, hoursSinceLast: number) {
    const { spaceId, botId, threadId, userId } = identity;
    await system.run.deleteMany({ where: { botId } });
    await system.bot.update({
      where: { id: botId },
      data: { checkInRules: checkInRulesColumn(rules) },
    });
    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "earlier check-in", status: "completed" },
    });
    await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        userId,
        taskId: task.id,
        status: "completed",
        trigger: "routine",
        clientNonce: `strategic-initiative:${botId}:earlier`,
        createdAt: new Date(now.getTime() - hoursSinceLast * HOUR),
      },
    });
    const jobs = {
      enqueue: vi.fn(async () => undefined),
      enqueueIn: vi.fn(),
      enqueueManyIn: vi.fn(),
      cancelIn: vi.fn(),
      cancel: vi.fn(),
      close: vi.fn(),
    };
    await reconcileStrategicInitiatives({ prisma: system, jobs, now, pageSize: 50 });
    return (await system.run.count({ where: { botId } })) > 1;
  }

  const rules = (frequency: BotCheckInRules["frequency"]): BotCheckInRules => ({
    raise: "",
    skip: "",
    frequency,
    tone: "",
  });

  it("checks in daily without rules, never slipping past the sweep's hour", async () => {
    expect(await checksIn(null, 22.5)).toBe(false);
    expect(await checksIn(null, 23.5)).toBe(true);
  });

  it("waits a week for weekly rules", async () => {
    expect(await checksIn(rules("weekly"), 3 * 24)).toBe(false);
    expect(await checksIn(rules("weekly"), 7 * 24 - 0.5)).toBe(true);
  });

  it("checks in twice a day or every three days when the rules say so", async () => {
    expect(await checksIn(rules("twice_daily"), 10.5)).toBe(false);
    expect(await checksIn(rules("twice_daily"), 11.5)).toBe(true);
    expect(await checksIn(rules("every_3_days"), 2 * 24)).toBe(false);
    expect(await checksIn(rules("every_3_days"), 3 * 24)).toBe(true);
  });

  it("keeps a change made from rules read before a clear from bringing them back", async () => {
    const { spaceId, botId, threadId } = identity;
    await system.bot.update({
      where: { id: botId },
      data: { checkInRules: checkInRulesColumn(rules("weekly")) },
    });
    const commit = (expected: BotCheckInRules | null) =>
      commitBotUpdate({
        prisma: system,
        notify: async () => undefined,
        spaceId,
        threadId,
        botId,
        emitBotUpdated: true,
        expectedCheckInRules: expected,
        data: { checkInRules: { ...rules("weekly"), tone: "Brief" } },
      });
    await system.bot.update({
      where: { id: botId },
      data: { checkInRules: checkInRulesColumn(null) },
    });
    await expect(commit(rules("weekly"))).rejects.toMatchObject({ code: "P2025" });
    expect((await system.bot.findUniqueOrThrow({ where: { id: botId } })).checkInRules).toBeNull();
    await expect(commit(null)).resolves.toBeTruthy();
  });
});
