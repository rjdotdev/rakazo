import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { readBotAnalytics } from "./bot-analytics.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the owner, as
// `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;

describePostgres("bot analytics (PostgreSQL)", () => {
  const suffix = `${process.pid}-${randomBytes(3).toString("hex")}`;
  const organizationId = `analytics-org-${suffix}`;
  const spaceId = `analytics-space-${suffix}`;
  const soloSpaceId = `analytics-solo-${suffix}`;
  const [olivia, alice, bob, carol, dave, erin] = [
    "olivia",
    "alice",
    "bob",
    "carol",
    "dave",
    "erin",
  ].map((name) => `analytics-${name}-${suffix}`) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const botId = `analytics-bot-${suffix}`;
  const otherBotId = `analytics-other-${suffix}`;
  const soloBotId = `analytics-solo-bot-${suffix}`;
  const now = new Date();
  const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;
  let system: PrismaClient;

  async function message(
    threadId: string,
    seq: number,
    at: Date,
    author: { authorUserId?: string; role?: "user" | "bot"; botId?: string } = {},
  ) {
    return system.message.create({
      data: {
        threadId,
        seq,
        role: author.role ?? "user",
        botId: author.botId,
        authorUserId: author.authorUserId,
        blocks: [{ kind: "text", text: "hello" }],
        createdAt: at,
      },
      select: { id: true },
    });
  }

  const read = (userId: string, days: 7 | 30 | 90, readSpaceId = spaceId, readBotId = botId) =>
    runAsTenant({ spaceId: readSpaceId, userId }, () =>
      readBotAnalytics(
        app.prisma,
        { spaceId: readSpaceId, userId },
        { botId: readBotId, days },
        now,
      ),
    );

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    app = createDb(runtimeUrl!, { poolMax: 4 });
    system = asSystem(owner.prisma);
    await system.organization.create({
      data: { id: organizationId, name: "Team", slug: organizationId, createdAt: new Date() },
    });
    for (const id of [spaceId, soloSpaceId]) {
      await system.space.create({ data: { id, organizationId, name: id } });
    }
    const people = [olivia, alice, bob, carol, dave, erin];
    for (const userId of people) {
      await system.user.create({
        data: { id: userId, name: userId, email: `${userId}@rakazo.test`, emailVerified: true },
      });
      await system.member.create({
        data: { id: `m-${userId}`, organizationId, userId, role: "member", createdAt: new Date() },
      });
      await system.spaceMember.create({
        data: {
          id: `sm-${userId}`,
          spaceId,
          organizationId,
          userId,
          role: userId === olivia ? "owner" : "member",
          createdAt: new Date(),
        },
      });
    }
    await system.spaceMember.create({
      data: {
        id: `sm-solo-${alice}`,
        spaceId: soloSpaceId,
        organizationId,
        userId: alice,
        role: "owner",
        createdAt: new Date(),
      },
    });
    for (const [id, inSpace, mode] of [
      [botId, spaceId, "private"],
      [otherBotId, spaceId, "shared"],
      [soloBotId, soloSpaceId, "shared"],
    ] as const) {
      await system.bot.create({
        data: {
          id,
          spaceId: inSpace,
          userId: alice,
          name: id,
          color: "#000",
          conversationMode: mode,
        },
      });
    }

    // Olivia wrote in the bot's shared chat long ago, before it gave members private chats.
    const shared = await system.thread.create({ data: { spaceId, userId: alice, botId } });
    await message(shared.id, 0, daysAgo(100), { authorUserId: olivia });
    await message(shared.id, 1, daysAgo(1), { authorUserId: olivia });
    await message(shared.id, 2, daysAgo(1), { role: "bot", botId });
    await message(shared.id, 3, daysAgo(1));

    const bobChat = await system.thread.create({
      data: { spaceId, userId: bob, memberBotId: botId, memberUserId: bob },
    });
    await message(bobChat.id, 0, daysAgo(60), { authorUserId: bob });
    await message(bobChat.id, 1, daysAgo(2), { authorUserId: bob });
    const carolChat = await system.thread.create({
      data: { spaceId, userId: carol, memberBotId: botId, memberUserId: carol },
    });
    await message(carolChat.id, 0, daysAgo(3), { authorUserId: carol });

    // Dave reached the bot only from a group chat, where his message started its run.
    const group = await system.chatGroup.create({ data: { spaceId, userId: dave, name: "Team" } });
    const groupThread = await system.thread.create({
      data: { spaceId, userId: dave, groupId: group.id },
    });
    const daveMessage = await message(groupThread.id, 0, daysAgo(10), { authorUserId: dave });
    await message(groupThread.id, 1, daysAgo(5), { authorUserId: erin });
    const task = await system.task.create({
      data: { spaceId, botId, threadId: groupThread.id, userId: dave, prompt: "", status: "done" },
    });
    await system.run.create({
      data: {
        spaceId,
        botId,
        threadId: groupThread.id,
        taskId: task.id,
        userId: dave,
        status: "completed",
        trigger: "user",
        sourceMessageId: daveMessage.id,
      },
    });

    // Erin only used another bot.
    const otherChat = await system.thread.create({
      data: { spaceId, userId: alice, botId: otherBotId },
    });
    await message(otherChat.id, 0, daysAgo(1), { authorUserId: erin });
  });

  afterAll(async () => {
    if (!owner) return;
    await system.space.deleteMany({ where: { id: { in: [spaceId, soloSpaceId] } } });
    await system.user.deleteMany({
      where: { id: { in: [olivia, alice, bob, carol, dave, erin] } },
    });
    await system.organization.deleteMany({ where: { id: organizationId } });
    await owner.prisma.$disconnect();
    await owner.pool.end();
    await app.prisma.$disconnect();
    await app.pool.end();
  });

  it("counts everyone who wrote to the bot, private chats and group chats included", async () => {
    await expect(read(alice, 7)).resolves.toEqual({ uniqueUsers: 3, newUsers: 1 });
    await expect(read(alice, 30)).resolves.toEqual({ uniqueUsers: 4, newUsers: 2 });
    await expect(read(alice, 90)).resolves.toEqual({ uniqueUsers: 4, newUsers: 3 });
  });

  it("shows a Space owner the same counts and refuses anyone else", async () => {
    await expect(read(olivia, 30)).resolves.toEqual({ uniqueUsers: 4, newUsers: 2 });
    await expect(read(bob, 30)).rejects.toThrow(/owner/);
  });

  it("has nothing to show for a bot nobody else can use", async () => {
    await expect(read(alice, 30, soloSpaceId, soloBotId)).resolves.toBeNull();
  });
});
