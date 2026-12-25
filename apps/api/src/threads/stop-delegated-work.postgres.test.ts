import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import {
  CursorCloudAgentEmulator,
  CursorCloudAgentProvider,
  cancelThreadRuns,
  executeCloudAgentTool,
  finishThreadStop,
  handoffToGroupBot,
  hasDelegatedWork,
  messageBot,
  pollCloudAgent,
  STOPPED_BY_MESSAGE_NOTE,
  STOPPED_ONLY_HERE_NOTE,
  spawnBot,
  stopThreadRuns,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  Prisma,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stopOwnerWork } from "../messaging/messaging-owner-commands.js";
import { sendThreadMessage } from "./thread-dispatch.js";
import { resolveThreadTarget } from "./thread-target.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

type Chat = { botId: string; threadId: string; name: string };

describe.skipIf(!enabled)("Stop reaches work a bot handed on (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let actor: Actor;
  let first: Chat;
  let second: Chat;
  let third: Chat;
  const enqueue = vi.fn(async () => undefined);
  const deps = () => ({
    prisma,
    jobs: { enqueue } as unknown as JobPublisher,
    events: { notify: vi.fn(async () => undefined) } as never,
    sandbox: {} as never,
  });

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `stop-${randomUUID()}` }),
    );
    actor = { spaceId: identity.spaceId, userId: identity.userId } as Actor;
    await system.bot.update({ where: { id: identity.botId }, data: { name: "First" } });
    first = { botId: identity.botId, threadId: identity.threadId, name: "First" };
    const peer = async (name: string): Promise<Chat> => {
      const bot = await system.bot.create({
        data: { ...actor, name, color: "primary", thread: { create: { ...actor } } },
        include: { thread: true },
      });
      return { botId: bot.id, threadId: bot.thread!.id, name };
    };
    second = await peer("Second");
    third = await peer("Third");
  });
  afterEach(async () => {
    await system.cloudAgent.deleteMany({ where: { spaceId: actor.spaceId } });
    await system.messagingIdentity.deleteMany({ where: { userId: actor.userId } });
    await system.organization.deleteMany({ where: { id: actor.spaceId } });
    await system.user.deleteMany({ where: { id: actor.userId } });
  });
  afterAll(() => close?.());

  /** A bot at work in its chat on what someone asked there. */
  async function asked(chat: Chat, data: Record<string, unknown> = {}) {
    const scope = { ...actor, botId: chat.botId, threadId: chat.threadId };
    const task = await system.task.create({ data: { ...scope, prompt: "Work", status: "queued" } });
    return system.run.create({
      data: { ...scope, taskId: task.id, status: "running", trigger: "user", ...data },
    });
  }
  type Run = Awaited<ReturnType<typeof asked>>;
  const end = (run: Run) =>
    system.run.update({ where: { id: run.id }, data: { status: "completed" } });
  const status = async (run: Run) =>
    (await system.run.findUniqueOrThrow({ where: { id: run.id } })).status;

  /** The run one bot's message starts in another bot's chat, already at work. */
  async function message(
    from: Chat,
    run: Run,
    to: Chat,
    intent: "request" | "result" | "fyi" = "request",
  ) {
    const sent = await runAsSystem("bot at work", () =>
      messageBot(
        deps(),
        run,
        { id: from.botId, name: from.name },
        {
          bot_id: to.botId,
          message: "Please look",
          intent,
          deliveryKey: `${run.id}:${randomUUID()}`,
        },
      ),
    );
    expect(sent).toMatchObject({ ok: true });
    const next = await system.run.findFirstOrThrow({
      where: { threadId: to.threadId, trigger: "bot_message" },
      orderBy: { createdAt: "desc" },
    });
    return system.run.update({ where: { id: next.id }, data: { status: "running" } });
  }
  const target = (chat: Chat) => resolveThreadTarget(prisma, actor, { botId: chat.botId });
  const stop = (chat: Chat) =>
    runAsTenant(actor, async () => stopThreadRuns(deps(), actor, await target(chat)));
  const send = (chat: Chat, text: string) =>
    runAsTenant(actor, async () =>
      sendThreadMessage(deps(), actor, await target(chat), { text, clientNonce: randomUUID() }),
    );

  /** Until another connection waits for a lock. */
  const someoneWaits = () =>
    vi.waitFor(async () => {
      const [{ waiting }] = await system.$queryRaw<[{ waiting: bigint }]>`
        SELECT count(*) AS waiting FROM pg_locks WHERE NOT granted`;
      expect(waiting).toBeGreaterThan(0n);
    });

  /** The owner's "stop" from a messaging app. */
  async function stopFromMessagingApp(on: object, send = async () => {}) {
    const recordIn = async (tx: PrismaClient, _to: unknown, [data]: [never]) => [
      (await tx.messagingOutbound.create({ data })).id,
    ];
    const identity = await system.messagingIdentity.findFirstOrThrow({
      where: { userId: actor.userId },
    });
    const event = { handle: randomUUID() } as never;
    await stopOwnerWork({ ...on, delivery: { recordIn, send } } as never, identity, event);
  }

  it("stops work two bots away once the first bot only waits, and no one else's", async () => {
    const run = await asked(first);
    const other = await message(first, await asked(first, { userId: "another-person" }), second);
    const handed = await message(first, run, second);
    const handedAgain = await message(second, handed, third);
    const direct = await asked(second);
    const fromThird = await message(third, await asked(third), second);
    await system.run.updateMany({
      where: { OR: [{ threadId: first.threadId }, { id: handed.id }] },
      data: { status: "completed" },
    });

    await send(first, "stop");

    expect(await status(handedAgain)).toBe("cancelled");
    for (const kept of [other, direct, fromThird]) expect(await status(kept)).toBe("running");
    expect(
      await system.event.findFirst({
        where: { threadId: third.threadId, runId: handedAgain.id, type: "run.cancelled" },
      }),
    ).not.toBeNull();
    expect(await system.run.count({ where: { threadId: first.threadId, status: "queued" } })).toBe(
      0,
    );
  });

  it("leaves the asking bot's own work alone when the bot that answered is stopped", async () => {
    const asker = await asked(second);
    const answering = await message(second, asker, first);
    const answer = await message(first, answering, second, "result");
    await stop(first);
    expect(await status(answering)).toBe("cancelled");
    expect(await status(answer)).toBe("running");
  });

  it("stops what earlier requests handed on together with the reply", async () => {
    const earlier = await asked(first);
    const fromEarlier = await message(first, earlier, second);
    await end(earlier);
    const fromReply = await message(first, await asked(first), third);

    await stop(first);
    expect(await status(fromReply)).toBe("cancelled");
    expect(await status(fromEarlier)).toBe("cancelled");
  });

  it("cancels every chat while a computer and the messaging service are slow", async () => {
    const run = await asked(first);
    const handed = await message(first, run, second);
    const handedAgain = await message(second, handed, third);
    const key = `slow-stop-${handed.id}`;
    const computer = await system.computer.create({
      data: { ...actor, scopeKey: key, homeKey: key, kind: "fake", providerRef: key },
    });
    const expiresAt = new Date(Date.now() + 60_000);
    await system.computerExecutionLease.create({
      data: { computerId: computer.id, botId: second.botId, runId: handed.id, expiresAt },
    });
    const slow = deferred<void>();
    const cancelRunWork = vi.fn(() => slow.promise);
    const stopping = runAsTenant(actor, () =>
      stopFromMessagingApp({ ...deps(), sandbox: { cancelRunWork } }, () => slow.promise),
    );
    try {
      await vi.waitFor(async () => expect(await status(handedAgain)).toBe("cancelled"));
      await vi.waitFor(() => expect(cancelRunWork).toHaveBeenCalledOnce());
    } finally {
      slow.resolve();
      await stopping;
    }
  });

  it("follows a group handoff, a new bot's task and what a helper handed on", async () => {
    const run = await asked(first);
    const group = await system.chatGroup.create({
      data: {
        ...actor,
        name: "Group",
        members: { create: [{ botId: first.botId }, { botId: third.botId }] },
        thread: { create: { ...actor } },
      },
    });
    const handoff = await runAsSystem("bot at work", () =>
      handoffToGroupBot(deps(), run, group.id, {
        bot_id: third.botId,
        message: "Your stage",
        deliveryKey: `${run.id}:message_group:1`,
      }),
    );
    if (!("runId" in handoff)) throw new Error("Handoff refused");
    const helperThread = await system.thread.create({
      data: { ...actor, helperBotId: first.botId },
    });
    const card = await system.message.create({
      data: { threadId: first.threadId, seq: 1_000, role: "bot", blocks: [] },
    });
    const helper = await asked(
      { ...first, threadId: helperThread.id },
      {
        trigger: BACKGROUND_HELPER_TRIGGER,
        delegatedFromRunId: run.id,
        sourceMessageId: card.id,
      },
    );
    const fromHelper = await message(first, helper, second);
    const spawned = await runAsSystem("bot at work", () =>
      spawnBot(deps(), {
        spawnedBy: { id: first.botId, name: first.name, ...actor },
        runId: run.id,
        name: "Fourth",
        prompt: "Research this",
      }),
    );
    if (!("botId" in spawned)) throw new Error("Bot not created");
    const task = await system.run.findFirstOrThrow({ where: { botId: spawned.botId } });
    await end(run);
    await stop(first);
    for (const id of [handoff.runId, helper.id, fromHelper.id, task.id])
      expect((await system.run.findUniqueOrThrow({ where: { id } })).status).toBe("cancelled");
  });

  /** A coding agent the run launched, with the tool any run can use on it. */
  async function codingAgent(run: Run) {
    const wire = new CursorCloudAgentEmulator();
    const cloud = {
      ...deps(),
      cloudAgent: {
        key: `stop:${actor.spaceId}`,
        spaceId: actor.spaceId,
        provider: new CursorCloudAgentProvider({ apiKey: "fake-key", fetch: wire.fetch }),
      },
    };
    const tool = (by: Run, name: string, args: Record<string, unknown>) =>
      runAsSystem("bot at work", () =>
        executeCloudAgentTool(
          cloud,
          {
            ...actor,
            botId: second.botId,
            operationId: `${by.id}:cloud_agent_${name}:1`,
            traceId: "test",
            signal: new AbortController().signal,
          },
          by,
          `cloud_agent_${name}`,
          args,
        ),
      );
    const launched = await tool(run, "launch", {
      prompt: "Add README",
      repository: "https://github.com/example/demo",
    });
    if (!("id" in launched)) throw new Error("Launch refused");
    const { id } = launched;
    const poll = () =>
      runAsSystem("cloud agent poll job", () => pollCloudAgent(cloud, { agentId: id }));
    await poll();
    /** The remote work ends, and the poll that sees it starts the bot's reporting turn. */
    const complete = async () => {
      wire.complete([...wire.agents.keys()][0]!);
      await poll();
      return system.run.findFirstOrThrow({
        where: { ...actor, trigger: "cloud_agent" },
        orderBy: { createdAt: "desc" },
      });
    };
    return {
      id,
      tool,
      poll,
      complete,
      row: () => system.cloudAgent.findUniqueOrThrow({ where: { id } }),
    };
  }

  it.each([false, true])(
    "cancels a coding agent without waking its bot, already being cancelled: %s",
    async (cancelling) => {
      const run = await asked(first);
      const handed = await message(first, run, second);
      const agent = await codingAgent(handed);
      if (cancelling) await agent.tool(handed, "cancel", { id: agent.id });
      await Promise.all([end(run), end(handed)]);

      enqueue.mockClear();
      await stop(first);
      expect(enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ name: "cloud_agent.poll", payload: { agentId: agent.id } }),
      );
      await agent.poll();

      expect(await agent.row()).toMatchObject({ status: "cancelled" });
      expect(await system.run.count({ where: { ...actor, trigger: "cloud_agent" } })).toBe(0);
    },
  );

  it("follows a coding agent's follow-up to who asked for it, and refuses one after Stop", async () => {
    const handed = await message(first, await asked(first), second);
    const agent = await codingAgent(handed);
    const finish = () =>
      system.cloudAgent.update({
        where: { id: agent.id },
        data: { status: "completed", followup: Prisma.DbNull },
      });
    const followUp = (by: Run) => agent.tool(by, "reply", { id: agent.id, prompt: "And tests" });

    await finish();
    await followUp(await asked(second));
    await stop(first);
    expect(await agent.row()).toMatchObject({ status: "running", cancelRequested: false });

    await finish();
    await expect(followUp(handed)).rejects.toThrow();
    await followUp(await message(first, await asked(first), second));
    await stop(first);
    expect(await agent.row()).toMatchObject({ cancelRequested: true });
  });

  it("ends when a coding agent's own wake turn sent the follow-up", async () => {
    const handed = await message(first, await asked(first), second);
    const agent = await codingAgent(handed);
    await end(handed);
    const { generation } = await system.cloudAgent.update({
      where: { id: agent.id },
      data: { status: "completed" },
    });
    const wake = await asked(second, {
      trigger: "cloud_agent",
      clientNonce: `cloud-agent-wake-run:${agent.id}:${generation}`,
    });
    await agent.tool(wake, "reply", { id: agent.id, prompt: "And tests" });

    await stop(third);
    expect(await status(wake)).toBe("running");
    await stop(first);
    expect(await status(wake)).toBe("cancelled");
    expect(await agent.row()).toMatchObject({ cancelRequested: true });
  });

  it("gives a person waiting in the other chat their turn", async () => {
    const run = await asked(first);
    const handed = await message(first, run, second);
    await send(second, "What about my question?");
    await stop(first);
    expect(await status(handed)).toBe("cancelled");
    const turn = await system.run.findFirstOrThrow({
      where: { threadId: second.threadId, trigger: "follow_up", status: "queued" },
    });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ runId: turn.id }) }),
    );
  });

  it("gives a question the stopped bot had read but not answered its turn", async () => {
    const run = await asked(first);
    const task = await asked(second, { trigger: "spawn", clientNonce: `spawn:${run.id}:task` });
    await send(second, "What about my question?");
    const read = { where: { runId: task.id }, data: { claimedAt: new Date() } };
    expect((await system.steeringMessage.updateMany(read)).count).toBe(1);
    await stop(first);
    expect(await status(task)).toBe("cancelled");
    expect(await system.run.count({ where: { threadId: second.threadId, status: "queued" } })).toBe(
      1,
    );
  });

  it("releases a read message even when another run holds the chat or it came before the handoff", async () => {
    const run = await asked(first);
    await asked(second);
    await send(second, "What about my question?");
    const handed = await message(first, run, second);
    const claimed = await system.steeringMessage.updateMany({
      where: { botId: second.botId },
      data: { runId: handed.id, claimedAt: new Date() },
    });
    expect(claimed.count).toBe(1);
    await stop(first);
    expect(
      await system.steeringMessage.findFirst({ where: { botId: second.botId } }),
    ).toMatchObject({ runId: null, claimedAt: null });
  });

  it("starts a request that waited behind the stopped run", async () => {
    const handed = await message(first, await asked(first), second);
    const waiting = await message(third, await asked(third), second);
    await system.run.update({ where: { id: handed.id }, data: { status: "waiting_takeover" } });
    await system.run.update({
      where: { id: waiting.id },
      data: { status: "queued", wakeAt: new Date(Date.now() + 300_000) },
    });
    enqueue.mockClear();
    await stop(first);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { runId: waiting.id } }),
    );
  });

  it("follows an update nobody asked for", async () => {
    const told = await message(first, await asked(first), second, "fyi");
    const handed = await message(second, told, third);
    await stop(first);
    expect(await status(told)).toBe("cancelled");
    expect(await status(handed)).toBe("cancelled");
  });

  it("counts an answer to a group member for the group, not for the bot that answered", async () => {
    const group = await system.chatGroup.create({
      data: {
        ...actor,
        name: "Group",
        members: { create: [{ botId: first.botId }, { botId: third.botId }] },
        thread: { create: { ...actor } },
      },
      include: { thread: true },
    });
    const inGroup = { ...first, threadId: group.thread!.id };
    const answering = await message(inGroup, await asked(inGroup), second);
    const answer = await message(second, answering, first, "result");
    await stop(second);
    expect(await status(answer)).toBe("running");
    await runAsTenant(actor, async () =>
      stopThreadRuns(
        deps(),
        actor,
        await resolveThreadTarget(prisma, actor, { groupId: group.id }),
      ),
    );
    expect(await status(answer)).toBe("cancelled");
  });

  it("looks up a long chain of updates in a few reads per link", async () => {
    const ring = [first, second, third];
    let last = await asked(first);
    for (let link = 0; link < 15; link++) {
      const next = await message(ring[link % 3]!, last, ring[(link + 1) % 3]!, "fyi");
      await end(last);
      last = next;
    }
    const findFirst = vi.fn((args: never) => system.run.findFirst(args));
    const db = {
      run: { findMany: system.run.findMany, findFirst },
      message: system.message,
      cloudAgent: system.cloudAgent,
    } as never;
    expect(await hasDelegatedWork(db, actor, "another-chat")).toBe(false);
    expect(findFirst.mock.calls.length).toBeLessThan(60);
    await stop(first);
    expect(await status(last)).toBe("cancelled");
  });

  it("has cancelled everything once it commits, and keeps what was asked for after Stop", async () => {
    const run = await asked(first);
    const handed = [await message(first, run, second), await message(first, run, third)];
    await runAsTenant(actor, async () => {
      const chat = await target(first);
      // The process ends here: only the commit is left.
      await prisma.$transaction((tx) => cancelThreadRuns(actor, chat)(tx));
    });
    const later = await message(first, await asked(first), second);
    for (const one of handed) expect(await status(one)).toBe("cancelled");
    expect(await status(later)).toBe("running");
  });

  it.each(["button", "typed", "typed in a group", "messaging app"])(
    "still stops this chat when another one cannot be cancelled, and says so: %s",
    async (how) => {
      const group = await system.chatGroup.create({
        data: {
          ...actor,
          name: "Group",
          members: { create: [{ botId: first.botId }, { botId: third.botId }] },
          thread: { create: { ...actor } },
        },
        include: { thread: true },
      });
      const inGroup = how === "typed in a group";
      const chat = inGroup ? { ...first, threadId: group.thread!.id } : first;
      const run = await asked(chat);
      const handed = [await message(chat, run, second), await message(chat, run, third)];
      const stopOnce = () =>
        runAsTenant(actor, async () => {
          const to = inGroup ? { groupId: group.id } : { botId: first.botId };
          const target = await resolveThreadTarget(prisma, actor, to);
          if (how === "button") return stopThreadRuns(deps(), actor, target);
          if (how === "messaging app") return stopFromMessagingApp(deps());
          await sendThreadMessage(deps(), actor, target, {
            text: "stop",
            clientNonce: randomUUID(),
          });
        });
      await system.$transaction(
        async (holder) => {
          await holder.$queryRaw`SELECT id FROM threads WHERE id = ${third.threadId} FOR UPDATE`;
          await stopOnce();
        },
        { timeout: 15_000 },
      );
      expect(await status(run)).toBe("cancelled");
      for (const one of handed) expect(await status(one)).toBe("running");
      const said = async (role: string) =>
        (
          await system.message.findMany({
            where: { threadId: chat.threadId, role },
            orderBy: { seq: "asc" },
          })
        ).map((message) => message.blocks);
      const partly = [{ kind: "meta", text: STOPPED_ONLY_HERE_NOTE }];
      expect(await said("system")).toEqual([partly]);
      expect(await said("user")).toHaveLength(how.startsWith("typed") ? 1 : 0);
      if (how === "messaging app")
        expect(
          await system.messagingOutbound.findMany({ where: { body: STOPPED_ONLY_HERE_NOTE } }),
        ).toHaveLength(1);

      await stopOnce();
      for (const one of handed) expect(await status(one)).toBe("cancelled");
      if (how !== "button")
        expect(await said("system")).toEqual([
          partly,
          [{ kind: "meta", text: STOPPED_BY_MESSAGE_NOTE }],
        ]);
    },
  );

  it("refuses an answer that comes during Stop, and keeps a request made after it", async () => {
    const run = await asked(first);
    const handed = await message(first, run, second);
    await runAsTenant(actor, async () => {
      const chat = await target(first);
      const stopped = await prisma.$transaction(cancelThreadRuns(actor, chat));
      await expect(message(second, handed, first, "result")).rejects.toThrow("ok: false");
      const next = await message(first, await asked(first), third);
      await finishThreadStop(deps(), actor, stopped);
      expect(await status(next)).toBe("running");
    });
  });

  it("stops what is handed on between its first look and its locks", async () => {
    const handed = await message(first, await asked(first), second);
    let slipped: Run | undefined;
    await runAsTenant(actor, async () => {
      const chat = await target(first);
      await prisma.$transaction((tx) => {
        const cloudAgent = {
          findMany: async (args: never) => {
            const agents = await tx.cloudAgent.findMany(args);
            slipped ??= await message(second, handed, third);
            return agents;
          },
        };
        const slow = new Proxy(tx, {
          get: (db, key) => (key === "cloudAgent" ? cloudAgent : Reflect.get(db, key)),
        });
        return cancelThreadRuns(actor, chat)(slow);
      });
    });
    expect(await status(slipped!)).toBe("cancelled");
  });

  it("stops work resumed by the answer to the other bot's question", async () => {
    const handed = await message(first, await asked(first), second);
    const question = await message(second, handed, first, "request");
    const resumed = await message(first, question, second, "result");
    await system.run.updateMany({
      where: { id: { in: [handed.id, question.id] } },
      data: { status: "completed" },
    });
    await stop(first);
    expect(await status(resumed)).toBe("cancelled");
  });

  it.each(["another chat", "this chat after Stop"])(
    "keeps a coding agent's follow-up from %s and the turn that reports it",
    async (from) => {
      const handed = await message(first, await asked(first), second);
      const agent = await codingAgent(handed);
      const ownReport = await agent.complete();
      await stop(first);
      expect(await status(ownReport)).toBe("cancelled");

      const asker = await asked(from === "another chat" ? third : second);
      await agent.tool(asker, "reply", { id: agent.id, prompt: "And tests" });
      await agent.poll();
      await stop(first);
      expect(await agent.row()).toMatchObject({ status: "running", cancelRequested: false });
      const report = await agent.complete();
      expect(report.id).not.toBe(ownReport.id);
      await stop(first);
      expect(await status(report)).toBe("queued");

      // Whose turn that is stays known once the first chat's work asks for more.
      const again = await message(first, await asked(first), second);
      await agent.tool(again, "reply", { id: agent.id, prompt: "And docs" });
      await stop(first);
      expect(await agent.row()).toMatchObject({ cancelRequested: true });
      expect(await status(report)).toBe("queued");
    },
  );

  it("answers a typed stop in a group, and replays a retried one without stopping newer work", async () => {
    const group = await system.chatGroup.create({
      data: {
        ...actor,
        name: "Group",
        members: { create: [{ botId: first.botId }, { botId: third.botId }] },
        thread: { create: { ...actor } },
      },
      include: { thread: true },
    });
    const inGroup = { ...first, threadId: group.thread!.id };
    const run = await asked(inGroup);
    const handed = await message(inGroup, run, second);
    await end(run);
    const clientNonce = randomUUID();
    const typeStop = () =>
      runAsTenant(actor, async () =>
        sendThreadMessage(
          deps(),
          actor,
          await resolveThreadTarget(prisma, actor, { groupId: group.id }),
          { text: "stop", clientNonce },
        ),
      );
    const receipt = await typeStop();
    expect(await status(handed)).toBe("cancelled");
    const note = await system.message.findFirstOrThrow({
      where: { threadId: inGroup.threadId, role: "system" },
    });
    expect(note.blocks).toEqual([{ kind: "meta", text: STOPPED_BY_MESSAGE_NOTE }]);

    const newer = await message(inGroup, await asked(inGroup), second);
    expect(await typeStop()).toEqual(receipt);
    expect(await status(newer)).toBe("running");
  });

  it("still answers a typed stop when the work ended just before it", async () => {
    await runAsTenant(actor, async () => {
      const note = { botId: first.botId, always: true };
      await prisma.$transaction(cancelThreadRuns(actor, await target(first), note));
    });
    const [message] = await system.message.findMany({ where: { threadId: first.threadId } });
    expect(message?.blocks).toEqual([{ kind: "meta", text: STOPPED_BY_MESSAGE_NOTE }]);
  });

  it("delivers a group handoff once after it loses a deadlock with Stop", async () => {
    const run = await asked(first);
    const group = await system.chatGroup.create({
      data: {
        ...actor,
        name: "Group",
        members: { create: [{ botId: first.botId }, { botId: third.botId }] },
        thread: { create: { ...actor } },
      },
      include: { thread: true },
    });
    const groupThreadId = group.thread!.id;
    const [held, wanted] = [run.threadId, groupThreadId].sort();
    const transaction = vi.spyOn(prisma, "$transaction");
    let handingOff: ReturnType<typeof handoffToGroupBot> | undefined;
    // Locks the two chats the other way round, as Stop in the second one does.
    await system.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${wanted} FOR UPDATE`;
        handingOff = runAsSystem("bot at work", () =>
          handoffToGroupBot(deps(), run, group.id, {
            bot_id: third.botId,
            message: "Your stage",
            deliveryKey: `${run.id}:message_group:1`,
          }),
        );
        handingOff.catch(() => undefined);
        await someoneWaits();
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${held} FOR UPDATE`;
      },
      { timeout: 15_000 },
    );
    expect(await handingOff).toMatchObject({ ok: true });
    const tries = await Promise.allSettled(transaction.mock.results.map(({ value }) => value));
    transaction.mockRestore();
    expect(tries.filter((one) => one.status === "rejected")).toHaveLength(1);
    expect(await system.run.count({ where: { threadId: groupThreadId } })).toBe(1);
    expect(await system.message.count({ where: { threadId: groupThreadId } })).toBe(1);
  });

  it("tries again when Stop and a delivery wait for each other", async () => {
    const handed = await message(first, await asked(first), second);
    let stopping: Promise<void> | undefined;
    // A delivery holds the other chat and wants this one, which Stop holds.
    await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${second.threadId} FOR UPDATE`;
      stopping = stop(first);
      stopping.catch(() => undefined);
      await someoneWaits();
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${first.threadId} FOR UPDATE`;
    });
    await stopping;
    expect(await status(handed)).toBe("cancelled");
  });
});
