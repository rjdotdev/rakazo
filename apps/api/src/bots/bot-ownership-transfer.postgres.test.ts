import { randomUUID } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  computerScopeKey,
  createDb,
  createThreadEvents,
  installAuditEventStore,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { handleRpcError } from "../rpc-errors.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("bots: transfer ownership (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  const notify = vi.fn(async (_threadId: string, _seq: number) => undefined);
  const publishSpaceChange = vi.fn(async (_spaceId: string, _kind: string) => undefined);
  const users: string[] = [];

  type Person = { id: string; organizationId: string; actor: Actor };

  async function person(name: string, organizationId?: string): Promise<Person> {
    const id = `transfer-${name}-${randomUUID()}`;
    users.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    const orgId = organizationId ?? id;
    if (!organizationId) {
      await system.organization.create({ data: { id, name: "Personal", slug: id, createdAt } });
    }
    await system.member.create({
      data: {
        id: `m-${id}`,
        organizationId: orgId,
        userId: id,
        role: organizationId ? "member" : "owner",
        createdAt,
      },
    });
    return {
      id,
      organizationId: orgId,
      actor: { userId: id, spaceId: "", email: `${id}@example.test`, isDeploymentOwner: false },
    };
  }

  async function join(spaceId: string, someone: Person, role: "owner" | "member") {
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId: someone.organizationId,
        userId: someone.id,
        role,
        createdAt: new Date(),
      },
    });
  }

  async function team(label: string) {
    const owner = await person(`${label}-owner`);
    const maker = await person(`${label}-maker`, owner.organizationId);
    const other = await person(`${label}-other`, owner.organizationId);
    const spaceId = randomUUID();
    await system.space.create({
      data: {
        id: spaceId,
        organizationId: owner.organizationId,
        name: label,
        createdByUserId: owner.id,
      },
    });
    await join(spaceId, owner, "owner");
    await join(spaceId, maker, "member");
    await join(spaceId, other, "member");
    const at = (someone: Person): Actor => ({ ...someone.actor, spaceId });
    return { owner, maker, other, spaceId, at };
  }

  async function botWithComputer(
    someone: Person,
    spaceId: string,
    computer: Record<string, unknown> = {},
  ) {
    const bot = await botOf(someone, spaceId);
    const own = await system.computer.create({
      data: {
        spaceId,
        userId: someone.id,
        scope: "dedicated",
        scopeKey: computerScopeKey({
          mode: "dedicated",
          spaceId,
          userId: someone.id,
          botId: bot.id,
        }),
        homeKey: `home-${bot.id}`,
        kind: "docker",
        ...computer,
      },
    });
    await system.bot.update({ where: { id: bot.id }, data: { computerId: own.id } });
    return { bot, computer: own };
  }

  async function botOf(someone: Person, spaceId: string, data: Record<string, unknown> = {}) {
    const bot = await system.bot.create({
      data: { spaceId, userId: someone.id, name: "Planner", color: "test", ...data },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: someone.id, botId: bot.id },
    });
    return { ...bot, threadId: thread.id };
  }

  async function call(actor: Actor, path: string, input: unknown) {
    const { response } = await handler.handle(
      new Request(`http://127.0.0.1/rpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    const body = (await response!.json()) as { json: Record<string, unknown> };
    return { status: response!.status, json: body.json };
  }

  const transfer = (actor: Actor, botId: string, userId: string) =>
    call(actor, "bots/transferOwnership", { botId, userId });

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    installAuditEventStore(prisma);
    const deps = {
      prisma,
      jobs: {
        cancel: vi.fn(async () => undefined),
        enqueue: vi.fn(async () => undefined),
        enqueueManyIn: vi.fn(async () => undefined),
      },
      events: { ...createThreadEvents(prisma), notify, publishSpaceChange },
      env: {
        agentRuntime: "scripted",
        defaultProvider: "fake",
        defaultModel: "fake-model",
        webOrigin: "https://app.example.test",
        screenProxySecret: "fake-test-secret",
        sandboxProvider: "fake",
      },
      dataDir: "/tmp/rakazo-bot-transfer-test",
    } as unknown as RouterDeps;
    handler = new RPCHandler(createRouter(deps), {
      clientInterceptors: [
        onError((error, { path, signal }) => handleRpcError(error, path, signal)),
      ],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await system.organization.deleteMany({ where: { id: { in: users } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("hands a bot from its creator to another member, with its chat", async () => {
    const { maker, other, spaceId, at } = await team("handover");
    const bot = await botOf(maker, spaceId);

    await expect(transfer(at(maker), bot.id, other.id)).resolves.toEqual({
      status: 200,
      json: { ok: true },
    });

    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: other.id,
    });
    await expect(
      system.thread.findUniqueOrThrow({ where: { id: bot.threadId } }),
    ).resolves.toMatchObject({ userId: other.id });
  });

  it("lets only the bot's owner or a Space owner hand it on", async () => {
    const { owner, maker, other, spaceId, at } = await team("rights");
    const bot = await botOf(maker, spaceId);

    const refused = await transfer(at(other), bot.id, other.id);
    expect(refused.status).toBe(403);
    // Naming the owner it already has is no way around it.
    expect((await transfer(at(other), bot.id, maker.id)).status).toBe(403);
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: maker.id,
    });

    expect((await transfer(at(owner), bot.id, owner.id)).status).toBe(403);
    expect((await transfer(at(owner), bot.id, other.id)).status).toBe(200);
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: other.id,
    });
  });

  it("hands a bot only to an active member of its Space", async () => {
    const { owner, maker, spaceId, at } = await team("recipients");
    const bot = await botOf(maker, spaceId);
    const stranger = await person("recipients-stranger", owner.organizationId);
    const deactivated = await person("recipients-deactivated", owner.organizationId);
    await join(spaceId, deactivated, "member");
    await system.user.update({
      where: { id: deactivated.id },
      data: { deactivatedAt: new Date() },
    });

    for (const userId of [stranger.id, deactivated.id, "missing-user"]) {
      const refused = await transfer(at(maker), bot.id, userId);
      expect(refused.status).toBe(400);
    }
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: maker.id,
    });
  });

  it("marks a switched-off account in the members list", async () => {
    const { owner, maker, spaceId, at } = await team("listed");
    const deactivated = await person("listed-deactivated", owner.organizationId);
    await join(spaceId, deactivated, "member");
    await system.user.update({
      where: { id: deactivated.id },
      data: { deactivatedAt: new Date() },
    });

    const listed = await call(at(maker), "spaces/members/list", { spaceId });
    expect(listed.json.members).toContainEqual(
      expect.objectContaining({ userId: deactivated.id, deactivated: true }),
    );
    expect(listed.json.members).toContainEqual(
      expect.not.objectContaining({ deactivated: expect.anything() }),
    );
  });

  it("changes nothing when the bot already belongs to that member", async () => {
    const { maker, spaceId, at } = await team("again");
    const bot = await botOf(maker, spaceId);
    const before = await system.bot.findUniqueOrThrow({ where: { id: bot.id } });

    expect(await transfer(at(maker), bot.id, maker.id)).toEqual({
      status: 200,
      json: { ok: true },
    });
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: maker.id,
      updatedAt: before.updatedAt,
    });
  });

  it("refuses an archived bot, asking for it to be restored first", async () => {
    const { maker, other, spaceId, at } = await team("archived");
    const bot = await botOf(maker, spaceId, { archivedAt: new Date() });

    await expect(transfer(at(maker), bot.id, other.id)).resolves.toMatchObject({
      status: 409,
      json: { message: "Restore this bot before handing it to someone else." },
    });
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: maker.id,
    });
  });

  it("leaves giving bots to members to the Space owner when only owners may make bots", async () => {
    const { owner, maker, other, spaceId, at } = await team("policy");
    const bot = await botOf(maker, spaceId);
    await system.spacePolicy.create({ data: { spaceId, membersCreateBots: false } });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(403);
    expect((await transfer(at(maker), bot.id, owner.id)).status).toBe(200);
    expect((await transfer(at(owner), bot.id, other.id)).status).toBe(200);
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: other.id,
    });
  });

  it("pauses the last owner's routines on the bot and moves them, leaving everyone else's", async () => {
    const { maker, other, spaceId, at } = await team("routines");
    const bot = await botOf(maker, spaceId);
    const elsewhere = await botOf(maker, spaceId, { name: "Elsewhere" });
    const routine = (userId: string, botId: string, data: Record<string, unknown> = {}) =>
      system.routine.create({
        data: {
          spaceId,
          botId,
          userId,
          name: "Groceries",
          prompt: "List groceries",
          crons: ["0 9 * * 1"],
          active: true,
          nextRunAt: new Date(Date.now() + 60_000),
          computerPromptHash: "approved-by-maker",
          watchState: { fingerprint: "maker-account" },
          accountFailures: 2,
          ...data,
        },
      });
    const moved = await routine(maker.id, bot.id);
    const privateChat = await routine(maker.id, bot.id, { memberUserId: maker.id });
    const othersOwn = await routine(other.id, bot.id);
    const onAnotherBot = await routine(maker.id, elsewhere.id);
    const group = await system.chatGroup.create({
      data: { spaceId, userId: maker.id, name: "Team" },
    });
    const groupThread = await system.thread.create({
      data: { spaceId, userId: maker.id, groupId: group.id },
    });
    const inGroup = await routine(maker.id, bot.id, { threadId: groupThread.id });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    await expect(
      system.routine.findUniqueOrThrow({ where: { id: moved.id } }),
    ).resolves.toMatchObject({
      userId: other.id,
      active: false,
      nextRunAt: null,
      // What the last owner approved for their own computer does not carry over.
      computerPromptHash: null,
      watchState: null,
      accountFailures: 0,
      resumeOnRestore: false,
    });
    await expect(
      system.routine.findUniqueOrThrow({ where: { id: privateChat.id } }),
    ).resolves.toMatchObject({ userId: maker.id, memberUserId: maker.id, active: false });
    for (const untouched of [othersOwn, onAnotherBot, inGroup]) {
      await expect(
        system.routine.findUniqueOrThrow({ where: { id: untouched.id } }),
      ).resolves.toMatchObject({ userId: untouched.userId, active: true, accountFailures: 2 });
    }
    expect(publishSpaceChange).toHaveBeenCalledWith(spaceId, "routines");
  });

  it("ends the webhook key, browser routing and shared chat links the last owner set up", async () => {
    const { maker, other, spaceId, at } = await team("ends");
    const key = await system.secret.create({
      data: { userId: maker.id, spaceId, kind: "webhook", ciphertext: "fake" },
    });
    const bot = await botOf(maker, spaceId, {
      webhookSecretId: key.id,
      browserEgress: { revision: "maker-consent", deviceId: "maker-device" },
    });
    await system.messagingIdentity.create({
      data: {
        provider: "telegram",
        address: `maker-${bot.id}`,
        userId: maker.id,
        spaceId,
        botId: bot.id,
      },
    });
    await system.messagingLinkCode.create({
      data: {
        code: `code-${bot.id}`,
        userId: maker.id,
        spaceId,
        botId: bot.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    const after = await system.bot.findUniqueOrThrow({ where: { id: bot.id } });
    expect(after.webhookSecretId).toBeNull();
    expect(after.browserEgress).not.toMatchObject({ revision: "maker-consent" });
    expect(after.browserEgress).not.toHaveProperty("deviceId");
    await expect(system.secret.findUnique({ where: { id: key.id } })).resolves.toBeNull();
    await expect(system.messagingIdentity.count({ where: { botId: bot.id } })).resolves.toBe(0);
    await expect(system.messagingLinkCode.count({ where: { botId: bot.id } })).resolves.toBe(0);
    expect(publishSpaceChange).toHaveBeenCalledWith(spaceId, "browserRouting");
  });

  it("sends a workspace channel pointed at the bot back to that workspace's own bot", async () => {
    const { maker, other, spaceId, at } = await team("channels");
    const home = await botOf(maker, spaceId, { name: "Home" });
    const bot = await botOf(maker, spaceId);
    const workspace = await system.messagingInstallation.create({
      data: {
        provider: "slack",
        workspaceId: `T-${bot.id}`,
        workspaceName: "Maker's workspace",
        spaceId,
        userId: maker.id,
        botId: home.id,
        ciphertext: "fake",
      },
    });
    const channel = await system.externalConversation.create({
      data: {
        provider: "slack",
        workspaceId: workspace.workspaceId,
        externalKey: `${workspace.id}:C1`,
        conversationId: "C1",
        spaceId,
        botId: bot.id,
        userId: maker.id,
        teamChatRules: "Only answer questions about launches.",
      },
    });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    await expect(
      system.externalConversation.findUniqueOrThrow({ where: { id: channel.id } }),
    ).resolves.toMatchObject({
      botId: home.id,
      teamChatRules: "Only answer questions about launches.",
    });
  });

  it("keeps each member's link to their own private chat with a private bot", async () => {
    const { maker, other, spaceId, at } = await team("private-links");
    const bot = await botOf(maker, spaceId, { conversationMode: "private" });
    await system.messagingIdentity.create({
      data: {
        provider: "telegram",
        address: `maker-${bot.id}`,
        userId: maker.id,
        spaceId,
        botId: bot.id,
      },
    });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    await expect(
      system.messagingIdentity.count({ where: { botId: bot.id, userId: maker.id } }),
    ).resolves.toBe(1);
  });

  it("moves the bot's own computer with it and records the change", async () => {
    const { maker, other, spaceId, at } = await team("computer");
    const { bot, computer } = await botWithComputer(maker, spaceId);

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    await expect(
      system.computer.findUniqueOrThrow({ where: { id: computer.id } }),
    ).resolves.toMatchObject({ userId: other.id });
    await expect(
      system.auditEvent.findFirst({
        where: { action: "bot.ownership.transferred", targetId: bot.id },
      }),
    ).resolves.toMatchObject({ actorId: maker.id });
    const updated = await system.event.findFirst({
      where: { threadId: bot.threadId, type: "bot.updated" },
      select: { seq: true },
    });
    expect(updated).not.toBeNull();
    expect(notify).toHaveBeenCalledWith(bot.threadId, updated!.seq);
  });

  it("moves a computer of its own that it keeps while on the Team Computer", async () => {
    const { owner, maker, other, spaceId, at } = await team("kept");
    const { bot, computer } = await botWithComputer(maker, spaceId);
    const teamComputer = await system.computer.create({
      data: {
        spaceId,
        userId: owner.id,
        scope: "team",
        scopeKey: `team:${spaceId}:${owner.id}`,
        homeKey: `team-${spaceId}`,
        kind: "docker",
      },
    });
    await system.bot.update({ where: { id: bot.id }, data: { computerId: teamComputer.id } });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    await expect(
      system.computer.findUniqueOrThrow({ where: { id: computer.id } }),
    ).resolves.toMatchObject({ userId: other.id });
    await expect(
      system.computer.findUniqueOrThrow({ where: { id: teamComputer.id } }),
    ).resolves.toMatchObject({ userId: owner.id });
  });

  it("waits for work its owner started in its chat, which acts as them", async () => {
    const { maker, other, spaceId, at } = await team("busy");
    const bot = await botOf(maker, spaceId);
    const task = await system.task.create({
      data: {
        spaceId,
        botId: bot.id,
        threadId: bot.threadId,
        userId: maker.id,
        prompt: "Hi",
        status: "running",
      },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        botId: bot.id,
        threadId: bot.threadId,
        taskId: task.id,
        userId: maker.id,
        status: "running",
        trigger: "user",
        leaseOwner: "worker-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const busy =
      "This bot is still working for its owner. Let that finish or stop it, then try again.";

    await expect(transfer(at(maker), bot.id, other.id)).resolves.toMatchObject({
      status: 409,
      json: { message: busy },
    });

    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const message = await system.message.create({
      data: {
        threadId: bot.threadId,
        seq: 1,
        role: "user",
        authorUserId: maker.id,
        blocks: [{ kind: "text", text: "Also this" }],
      },
    });
    const queued = await system.steeringMessage.create({
      data: { messageId: message.id, botId: bot.id, userId: maker.id },
    });
    await expect(transfer(at(maker), bot.id, other.id)).resolves.toMatchObject({ status: 409 });

    await system.steeringMessage.delete({ where: { id: queued.id } });
    const ownChat = await system.thread.create({
      data: { spaceId, userId: maker.id, memberBotId: bot.id, memberUserId: maker.id },
    });
    const privateRun = await system.run.create({
      data: {
        spaceId,
        botId: bot.id,
        threadId: ownChat.id,
        taskId: task.id,
        userId: maker.id,
        status: "running",
        trigger: "user",
        leaseOwner: "worker-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await expect(transfer(at(maker), bot.id, other.id)).resolves.toMatchObject({ status: 409 });

    await system.run.update({ where: { id: privateRun.id }, data: { status: "completed" } });
    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);
  });

  it("ends the last owner's hold on the screen of the computer it takes", async () => {
    const { maker, other, spaceId, at } = await team("screen");
    const { bot, computer } = await botWithComputer(maker, spaceId, {
      // Held from before holders were recorded: a lease with none is its owner's.
      controlHolder: "user",
      controlLeaseId: "lease-1",
      controlLeaseExpiresAt: new Date(Date.now() + 60_000),
    });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);

    const after = await system.computer.findUniqueOrThrow({ where: { id: computer.id } });
    expect(after.userId).toBe(other.id);
    // Ended with the move, then released, so the new owner never inherits it.
    expect(after.controlLeaseExpiresAt?.getTime() ?? 0).toBeLessThanOrEqual(Date.now());
    expect(after.controlUserId).not.toBe(other.id);
  });

  it("refuses a bot with its own computer when the new owner has no room for another", async () => {
    const { maker, other, spaceId, at } = await team("quota");
    const { bot } = await botWithComputer(maker, spaceId);
    await botWithComputer(other, spaceId);
    vi.stubEnv("SANDBOX_MAX_COMPUTERS_PER_USER", "1");
    try {
      expect((await transfer(at(maker), bot.id, other.id)).status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
    }
    await expect(system.bot.findUniqueOrThrow({ where: { id: bot.id } })).resolves.toMatchObject({
      userId: maker.id,
    });
  });

  it("keeps its chat's summary readable for the new owner", async () => {
    const { maker, other, spaceId, at } = await team("summary");
    const bot = await botOf(maker, spaceId);
    await system.thread.update({
      where: { id: bot.threadId },
      data: { historyCompactionSummary: "Booked the train to Lyon" },
    });
    const before = await system.thread.findUniqueOrThrow({ where: { id: bot.threadId } });

    expect((await transfer(at(maker), bot.id, other.id)).status).toBe(200);
    await expect(
      system.thread.updateMany({
        where: {
          id: bot.threadId,
          historyCompactionGeneration: before.historyCompactionGeneration,
        },
        data: { historyCompactionSummary: "Summed up for the last owner" },
      }),
    ).resolves.toEqual({ count: 0 });

    const elsewhere = createDb(process.env.DATABASE_URL!);
    try {
      await expect(
        asSystem(elsewhere.prisma).thread.findUniqueOrThrow({ where: { id: bot.threadId } }),
      ).resolves.toMatchObject({
        userId: other.id,
        historyCompactionSummary: "Booked the train to Lyon",
      });
    } finally {
      await elsewhere.prisma.$disconnect();
      await elsewhere.pool.end();
    }
    const compacting = await system.thread.findUniqueOrThrow({ where: { id: bot.threadId } });
    await system.thread.updateMany({
      where: {
        id: bot.threadId,
        historyCompactionGeneration: compacting.historyCompactionGeneration,
      },
      data: { historyCompactionSummary: "Moved the train to Friday" },
    });
    const later = createDb(process.env.DATABASE_URL!);
    try {
      await expect(
        asSystem(later.prisma).thread.findUniqueOrThrow({ where: { id: bot.threadId } }),
      ).resolves.toMatchObject({ historyCompactionSummary: "Moved the train to Friday" });
    } finally {
      await later.prisma.$disconnect();
      await later.pool.end();
    }
  });
});
