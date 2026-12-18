import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { createThreadMessage } from "../threads/messages.js";
import { getBotAnalytics, setBotMinutesSaved } from "./bot-analytics.js";
import { createRepos } from "./bot-repository.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("bot analytics (PostgreSQL)", () => {
  const provider = "sendblue";
  const stamp = String(Date.now()).slice(-7);
  const ownerAddress = `+1557${stamp}`;
  const memberId = `analytics-member-${stamp}`;
  const returningId = `analytics-returning-${stamp}`;
  let prisma: PrismaClient;
  let close: () => Promise<void>;
  let owner: { userId: string; spaceId: string; botId: string; threadId: string };

  const actor = () => ({
    userId: owner.userId,
    spaceId: owner.spaceId,
    email: "analytics@example.com",
    isDeploymentOwner: false,
  });
  const read = (botId: string, days: 7 | 30 | 90 = 30) =>
    runAsTenant(owner, () => getBotAnalytics(prisma, actor(), { botId, days }));

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    close = async () => {
      await db.prisma.$disconnect();
      await db.pool.end();
    };
    owner = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider, address: ownerAddress }),
    );
    const system = asSystem(prisma);
    await system.user.createMany({
      data: [memberId, returningId].map((id) => ({
        id,
        name: id,
        email: `${id}@rakazo.test`,
        emailVerified: false,
      })),
    });
  });

  afterAll(async () => {
    if (prisma) {
      const system = asSystem(prisma, "test fixture cleanup");
      await system.messagingIdentity.deleteMany({ where: { provider, address: ownerAddress } });
      await system.organization.deleteMany({ where: { id: owner?.spaceId } });
      await system.user.deleteMany({
        where: { id: { in: [owner?.userId, memberId, returningId].filter(Boolean) } },
      });
    }
    await close?.();
  });

  it("counts shared and private chats of this bot only, and completed user runs only", async () => {
    const system = asSystem(prisma);
    const { spaceId, userId, botId, threadId } = owner;
    const other = await runAsTenant(owner, () =>
      createRepos(prisma).createBot(actor(), {
        name: "Other",
        description: "",
        instructions: "",
        notifyOnFinish: true,
      }),
    );
    const otherThread = await system.thread.findUniqueOrThrow({ where: { botId: other.id } });
    const privateThread = await system.thread.create({
      data: { spaceId, userId: memberId, memberBotId: botId, memberUserId: memberId },
    });
    const say = async (thread: string, bot: string, author: string, createdAt: Date) => {
      const { id } = await createThreadMessage(system, {
        threadId: thread,
        role: "user",
        blocks: [{ kind: "text", text: "hello" }],
        botId: bot,
        authorUserId: author,
      });
      await system.message.update({ where: { id }, data: { createdAt } });
    };
    const day = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * day);
    await say(threadId, botId, userId, ago(1));
    await say(threadId, botId, userId, ago(2));
    await say(privateThread.id, botId, memberId, ago(3));
    await say(threadId, botId, returningId, ago(1));
    await say(threadId, botId, returningId, ago(60));
    await say(otherThread.id, other.id, userId, ago(1));
    const run = async (
      status: string,
      trigger: string,
      extra: { groupReplyOptional?: boolean; firstResponseAt?: Date } = {},
    ) => {
      const task = await system.task.create({
        data: { spaceId, botId, threadId, userId, prompt: "x", status },
      });
      await system.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          taskId: task.id,
          userId,
          status,
          trigger,
          completedAt: new Date(),
          ...extra,
        },
      });
    };
    await run("completed", "user");
    await run("completed", "user");
    await run("failed", "user");
    await run("completed", "routine");
    await run("completed", "user", { groupReplyOptional: true, firstResponseAt: new Date() });
    await run("completed", "user", { groupReplyOptional: true });

    expect(await read(botId, 7)).toEqual({
      days: 7,
      activeUsers: 3,
      newUsers: 2,
      messages: 4,
      completedRequests: 3,
      minutesPerRequest: null,
    });
    expect(await read(botId, 90)).toMatchObject({ activeUsers: 3, newUsers: 3, messages: 5 });
  });

  it("keeps a saved estimate until it is cleared", async () => {
    await runAsTenant(owner, () =>
      setBotMinutesSaved(prisma, actor(), { botId: owner.botId, minutes: 45 }),
    );
    expect((await read(owner.botId)).minutesPerRequest).toBe(45);
    await runAsTenant(owner, () =>
      setBotMinutesSaved(prisma, actor(), { botId: owner.botId, minutes: null }),
    );
    expect((await read(owner.botId)).minutesPerRequest).toBeNull();
  });
});
