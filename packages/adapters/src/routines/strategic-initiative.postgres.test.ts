import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reconcileStrategicInitiatives } from "./strategic-initiative.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("daily check-in eligibility (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string };
  const address = `check-in-${randomUUID()}@rakazo.test`;
  const queued = async () => {
    await runAsSystem("check-in sweep", () =>
      reconcileStrategicInitiatives({
        prisma: db.prisma,
        jobs: { enqueue: async () => undefined } as never,
        now: new Date(),
        pageSize: 100,
      }),
    );
    const { count } = await system.run.deleteMany({
      where: { botId: identity.botId, clientNonce: { startsWith: "strategic-initiative:" } },
    });
    return count;
  };
  const server = (fields: { allBots?: boolean; enabled?: boolean }) =>
    system.mcpServer.create({
      data: {
        spaceId: identity.spaceId,
        userId: identity.userId,
        slug: randomUUID(),
        name: "Calendar",
        transport: "http",
        endpoint: "https://mcp.example.test",
        ...fields,
      },
    });

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const { userId, spaceId, botId } = await runAsSystem("check-in fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    identity = { userId, spaceId, botId };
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

  it("checks in for a connected app or MCP server only when the bot can use it", async () => {
    const { userId, spaceId, botId } = identity;
    expect(await queued()).toBe(0);

    const app = await system.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "composio",
        provider: "gmail",
        displayName: "Gmail",
        status: "connected",
      },
    });
    // Still being set up.
    expect(await queued()).toBe(0);
    await system.bot.update({
      where: { id: botId },
      data: { createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    });
    expect(await queued()).toBe(1);
    await system.connection.update({ where: { id: app.id }, data: { userId: "someone-else" } });
    expect(await queued()).toBe(0);
    await system.connection.update({
      where: { id: app.id },
      data: { userId, status: "revoked" },
    });
    expect(await queued()).toBe(0);

    const shared = await server({ allBots: true });
    expect(await queued()).toBe(1);
    await system.mcpServer.update({ where: { id: shared.id }, data: { enabled: false } });
    expect(await queued()).toBe(0);

    const assigned = await server({});
    expect(await queued()).toBe(0);
    await system.botMcpServer.create({
      data: { spaceId, userId, botId, serverId: assigned.id },
    });
    expect(await queued()).toBe(1);

    // Its findings would reach anyone else who can open the bot.
    const other = `check-in-member-${randomUUID()}`;
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
    const joined = { organizationId, userId: other, role: "member", createdAt: new Date() };
    await system.user.create({
      data: { id: other, name: "Other", email: `${other}@rakazo.test`, emailVerified: true },
    });
    try {
      // Joining the organization joins its first Space too.
      await system.member.create({ data: { id: `org-${other}`, ...joined } });
      expect(await queued()).toBe(0);
      await system.bot.update({ where: { id: botId }, data: { access: "selected" } });
      expect(await queued()).toBe(1);
      await system.botMember.create({ data: { spaceId, botId, userId: other, role: "user" } });
      expect(await queued()).toBe(0);
      await system.botMember.deleteMany({ where: { botId } });
      await system.spaceMember.update({
        where: { spaceId_userId: { spaceId, userId: other } },
        data: { role: "owner" },
      });
      expect(await queued()).toBe(0);
    } finally {
      await system.user.delete({ where: { id: other } });
    }
  });
});
