import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  BackgroundJob,
  MessagingInboundMessage,
  MessagingSurface,
  TeamChatInboundMessage,
} from "@rakazo/adapter-kit";
import { teamChatEngageJobKey } from "@rakazo/adapter-kit";
import {
  GraphileJobPublisher,
  MessagingDelivery,
  TeamChat,
  teamChatMirrorLeaseKey,
  toTeamChatInbound,
} from "@rakazo/adapters";
import { deferred as held } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  contentEncryptionOf,
  createDb,
  createExternalConversationRepos,
  createPool,
  heldLeases,
  OUTBOUND_KEY_SCOPE,
  provisionMessagingIdentity,
  runAsSystem,
  sendUserMessage as sendUserMessageTo,
  teamChatRunClientNonce,
  teamChatRunFromOwner,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { wakeMessageRoutines } from "./messaging-routine-wakes.js";
import { workspaceChannelBot } from "./messaging-runtime.js";
import { TeamChatBridge } from "./team-chat-bridge.js";

const databaseUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && databaseUrl && ownerUrl ? describe : describe.skip;

describePostgres("team chat engagement through Graphile jobs (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createPool>;
  let system: PrismaClient;
  let graphile: GraphileJobPublisher;
  let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  const address = `teamchat-${randomUUID()}@example.test`;
  /** Run continuations this process started; the rest go to Graphile. */
  const continued: string[] = [];

  beforeAll(async () => {
    db = createDb(databaseUrl!, { encryptContent: true });
    owner = createPool(ownerUrl!);
    system = asSystem(db.prisma);
    await runAsSystem("activate messaging encryption", () =>
      contentEncryptionOf(db.prisma)!.ring.current(OUTBOUND_KEY_SCOPE),
    );
    graphile = new GraphileJobPublisher(db.pool);
    identity = await runAsSystem("teamchat fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
  });

  afterAll(async () => {
    if (identity) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: identity.spaceId } });
      await system.user.deleteMany({ where: { id: identity.userId } });
    }
    await graphile?.close();
    await owner?.end();
    await db?.prisma.$disconnect();
    await db?.pool.end();
  });

  const jobs = {
    enqueue: async (job: BackgroundJob) => {
      if (job.name === "run.continue") continued.push(job.payload.runId);
      else await graphile.enqueue(job);
    },
    enqueueIn: (...args: Parameters<GraphileJobPublisher["enqueueIn"]>) =>
      graphile.enqueueIn(...args),
    cancelIn: (...args: Parameters<GraphileJobPublisher["cancelIn"]>) => graphile.cancelIn(...args),
    cancel: (key: string) => graphile.cancel(key),
  };
  const events = {
    sendUserMessage: (input: Parameters<typeof sendUserMessageTo>[1]) =>
      sendUserMessageTo(system, input),
    notify: vi.fn(async () => undefined),
  };

  function teamChat(judge?: ConstructorParameters<typeof TeamChat>[0]["judge"]) {
    return new TeamChat({ prisma: system, events, jobs, judge, ambientDebounceMs: 0 });
  }

  function bridge(
    chat = teamChat(),
    storeAttachment?: ConstructorParameters<typeof TeamChatBridge>[0]["storeAttachment"],
    fetchThreadHistory?: ConstructorParameters<typeof TeamChatBridge>[0]["fetchThreadHistory"],
  ) {
    return new TeamChatBridge({
      prisma: system,
      teamChat: chat,
      jobs,
      storeAttachment,
      fetchThreadHistory,
      providerId: "slack",
      botId: identity.botId,
    });
  }

  function message(overrides: Partial<TeamChatInboundMessage> = {}): TeamChatInboundMessage {
    return {
      eventId: `Ev-${randomUUID()}`,
      workspaceId: "T-1",
      kind: "mention",
      conversationKey: `channel:C-${identity.botId}`,
      conversationId: "slack:C-1",
      replyThreadId: null,
      senderId: "U-1",
      senderName: "Ada",
      content: "Can you look at the release?",
      ...overrides,
    };
  }

  async function job(key: string) {
    const { rows } = await owner.query<{ run_at: Date; queue_name: string | null }>(
      `select jobs.run_at, queues.queue_name
       from graphile_worker._private_jobs as jobs
       left join graphile_worker._private_job_queues as queues on queues.id = jobs.job_queue_id
       where jobs.key = $1`,
      [key],
    );
    return rows[0];
  }

  function row(id: string) {
    return system.externalMessage.findUniqueOrThrow({ where: { id } });
  }

  async function nextSeq(threadId: string) {
    const thread = await system.thread.update({
      where: { id: threadId },
      data: { nextMessageSeq: { increment: 1 } },
      select: { nextMessageSeq: true },
    });
    return thread.nextMessageSeq;
  }

  async function reply(threadId: string, runId: string, text: string) {
    return system.message.create({
      data: {
        threadId,
        seq: await nextSeq(threadId),
        role: "bot",
        botId: identity.botId,
        runId,
        blocks: [{ kind: "text", text }],
      },
    });
  }

  /** Delivery whose provider records each post. */
  function replies() {
    const sent: Array<{ threadId: string; body: string }> = [];
    const messaging = {
      platforms: () => [],
      sendToThread: vi.fn(async (request: { threadId: string; body: string }) => {
        sent.push({ threadId: request.threadId, body: request.body });
        return { handle: `1700.${sent.length + 1}` };
      }),
    } as unknown as MessagingSurface;
    const delivery = () =>
      new MessagingDelivery({
        prisma: system,
        messaging,
        events,
        jobs,
        artifacts: { get: vi.fn() },
      });
    return { delivery, sent };
  }

  it("starts a mention's run in the process that receives it and removes its backup job", async () => {
    const received = await runAsSystem("teamchat mention", () => bridge().receive(message()));
    const recorded = await row(received.externalMessageId);
    expect({
      status: recorded.status,
      continued: continued.includes(recorded.runId!),
      transcript: Boolean(recorded.threadMessageId),
      backup: await job(teamChatEngageJobKey(recorded.id)),
    }).toEqual({ status: "running", continued: true, transcript: true, backup: undefined });
  });

  it("seals both the live mention and the earlier messages it brings in", async () => {
    const conversationKey = `channel:history-${randomUUID()}`;
    const earlier = message({ conversationKey, kind: "ambient", content: "Earlier release notes" });
    const live = message({ conversationKey, replyThreadId: earlier.eventId });
    const received = await runAsSystem("teamchat history", () =>
      bridge(teamChat(), undefined, async () => [earlier]).receive(live),
    );
    const current = await row(received.externalMessageId);
    expect(current.content).toBe(live.content);
    const history = await system.externalMessage.findFirstOrThrow({
      where: {
        externalConversationId: current.externalConversationId,
        providerEventId: earlier.eventId,
      },
    });
    expect(history).toMatchObject({ content: earlier.content, engagementReason: "thread_history" });
    expect(history.threadMessageId).toBeTruthy();
    const stored = await owner.query(
      'SELECT content FROM external_messages WHERE "externalConversationId" = $1',
      [current.externalConversationId],
    );
    expect(stored.rows).toHaveLength(2);
    for (const record of stored.rows) expect(record.content).toMatch(/^rkz1:/);
  });

  it("schedules the end of routine routing as a job that hands the message to the agent", async () => {
    const before = Date.now();
    const deferred = await runAsSystem("teamchat routing", () =>
      bridge().receive(message(), { defer: true }),
    );
    expect(deferred.deferred).toBe(true);
    const expiry = await job(teamChatEngageJobKey(deferred.externalMessageId));
    expect(expiry!.run_at.getTime()).toBeGreaterThanOrEqual(before + 2 * 60_000 - 1_000);

    // The process routing it stopped; the job fires when routing's time is up.
    await teamChat().engageJob(deferred.externalMessageId);
    const answered = await row(deferred.externalMessageId);
    expect({ status: answered.status, run: Boolean(answered.runId) }).toEqual({
      status: "running",
      run: true,
    });
    expect(await job(teamChatEngageJobKey(deferred.externalMessageId))).toBeUndefined();
  });

  it("lets only one of a routine wake and the agent answer a deferred message", async () => {
    const routine = await system.routine.create({
      data: {
        spaceId: identity.spaceId,
        botId: identity.botId,
        userId: identity.userId,
        name: "Release desk",
        prompt: "Handle release requests.",
        crons: [],
        active: true,
        messageProvider: "slack",
      },
    });
    try {
      for (let round = 0; round < 3; round += 1) {
        const inbound = message();
        const deferred = await runAsSystem("teamchat routing", () =>
          bridge().receive(inbound, { defer: true }),
        );
        const event = {
          type: "message",
          provider: "slack",
          handle: inbound.eventId,
          threadId: inbound.conversationId,
          isDirect: false,
          from: inbound.senderId,
          fromLabel: inbound.senderName,
          channelName: null,
          participants: [],
          content: inbound.content,
          mediaUrl: null,
        } satisfies MessagingInboundMessage;
        // Routing races the job that fires when its time is up.
        await runAsSystem("teamchat race", () =>
          Promise.all([
            wakeMessageRoutines({ prisma: system, events, jobs }, deferred, event, {
              deliveryProvider: "slack",
              externalMessageId: deferred.externalMessageId,
            }),
            teamChat().engageJob(deferred.externalMessageId),
          ]),
        );
        const settled = await row(deferred.externalMessageId);
        const wakes = await system.message.count({
          where: {
            threadId: deferred.threadId,
            blocks: { array_contains: [{ kind: "delivery" }] },
          },
        });
        const agentRuns = settled.runId ? 1 : 0;
        expect({ answers: agentRuns + (settled.status === "ignored" ? 1 : 0) }).toEqual({
          answers: 1,
        });
        expect(settled.status === "ignored" ? wakes > 0 : true).toBe(true);
      }
    } finally {
      await system.routine.delete({ where: { id: routine.id } });
    }
  });

  it("leaves a message another process is still mirroring to that process", async () => {
    const download = held();
    const storing = held();
    const first = bridge(teamChat(), async () => {
      storing.resolve();
      await download.promise;
      throw new Error("download failed");
    });
    const delivery = message({
      attachments: [
        { name: "plan.pdf", mimeType: "application/pdf", fetch: async () => new Uint8Array() },
      ],
    });

    const receiving = runAsSystem("teamchat first delivery", () => first.receive(delivery));
    await storing.promise;
    const redelivered = await runAsSystem("teamchat redelivery", () => bridge().receive(delivery));
    const leased = await heldLeases(system, [
      teamChatMirrorLeaseKey(redelivered.externalMessageId),
    ]);
    const waiting = await row(redelivered.externalMessageId);
    download.resolve();
    const received = await receiving;
    const answered = await row(received.externalMessageId);

    expect({
      redelivered: redelivered.deferred,
      leased: leased.size,
      waiting: { status: waiting.status, transcript: waiting.threadMessageId },
      answered: { status: answered.status, transcript: Boolean(answered.threadMessageId) },
      released: (await heldLeases(system, [teamChatMirrorLeaseKey(answered.id)])).size,
      transcripts: await system.message.count({
        where: { clientNonce: `teamchat-transcript:slack:${delivery.eventId}` },
      }),
    }).toEqual({
      redelivered: false,
      leased: 1,
      waiting: { status: "received", transcript: null },
      answered: { status: "running", transcript: true },
      released: 0,
      transcripts: 1,
    });
  });

  it("drops a message for a Space being deleted, keeping its transcript and starting no run", async () => {
    await system.space.update({
      where: { id: identity.spaceId },
      data: {
        deletingAt: new Date(),
        deletionClaimId: `organization-deletion:${identity.spaceId}:x`,
      },
    });
    try {
      const received = await runAsSystem("teamchat deleting", () => bridge().receive(message()));
      const dropped = await row(received.externalMessageId);
      expect({
        status: dropped.status,
        run: dropped.runId,
        transcript: Boolean(dropped.threadMessageId),
        backup: await job(teamChatEngageJobKey(dropped.id)),
      }).toEqual({ status: "ignored", run: null, transcript: true, backup: undefined });
    } finally {
      await system.space.update({
        where: { id: identity.spaceId },
        data: { deletingAt: null, deletionClaimId: null },
      });
    }
  });

  it("records a finished run's team-chat reply once and sends it to the thread it came from", async () => {
    const received = await runAsSystem("teamchat reply", () =>
      bridge().receive(message({ replyThreadId: "1700.1" })),
    );
    const { runId } = await row(received.externalMessageId);
    await system.run.update({ where: { id: runId! }, data: { status: "completed" } });
    const thread = await system.thread.findUniqueOrThrow({
      where: { id: received.threadId },
      select: { nextMessageSeq: true },
    });
    await system.message.create({
      data: {
        threadId: received.threadId,
        seq: thread.nextMessageSeq + 100,
        role: "bot",
        botId: identity.botId,
        runId,
        blocks: [{ kind: "text", text: "Release looks good." }],
      },
    });
    const { delivery, sent } = replies();
    // The finishing process and the run's reply job both deliver it.
    await Promise.all([delivery().deliverRun(runId!), delivery().deliverRun(runId!)]);
    expect(sent).toEqual([{ threadId: "slack:C-1:1700.1", body: "Release looks good." }]);
    expect((await row(received.externalMessageId)).status).toBe("delivered");
  });

  it("relays a delegated reply once, past the previous release's marker and its deferred drop", async () => {
    const received = await runAsSystem("teamchat delegation", () =>
      bridge().receive(message({ replyThreadId: "1800.1" })),
    );
    const { runId } = await row(received.externalMessageId);
    const asked = await reply(received.threadId, runId!, "Asking the research bot.");
    const delegated = async (text: string) => {
      const source = await system.message.create({
        data: {
          threadId: received.threadId,
          seq: await nextSeq(received.threadId),
          role: "user",
          blocks: [{ kind: "text", text: "Look into the release." }],
          replyToMessageId: asked.id,
        },
      });
      const task = await system.task.create({
        data: {
          spaceId: identity.spaceId,
          botId: identity.botId,
          userId: identity.userId,
          threadId: received.threadId,
          prompt: "delegated",
          status: "completed",
        },
      });
      const run = await system.run.create({
        data: {
          spaceId: identity.spaceId,
          botId: identity.botId,
          userId: identity.userId,
          threadId: received.threadId,
          taskId: task.id,
          status: "completed",
          trigger: "bot_message",
          sourceMessageId: source.id,
        },
      });
      await reply(received.threadId, run.id, text);
      return run.id;
    };
    const byPrevious = await delegated("Posted by the previous release.");
    const unposted = await delegated("Not posted yet.");
    const afterDrop = await delegated("Ended after the drop.");
    const marker = async (id: string) =>
      (
        await owner.query<{ marked: boolean }>(
          `SELECT "teamChatMirroredAt" IS NOT NULL AS marked FROM runs WHERE id = $1`,
          [id],
        )
      ).rows[0]?.marked;
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../packages/db/prisma/migrations/20261214120100_drop_hand_rolled_delivery_state/migration.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const { delivery, sent } = replies();

    // While the previous release still runs: its marker stops this release, and this release's
    // own relay sets it so the previous release's bridge passes it over.
    await owner.query(`ALTER TABLE runs ADD COLUMN "teamChatMirroredAt" TIMESTAMP(3)`);
    await owner.query(
      `UPDATE runs SET "teamChatMirroredAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
      [byPrevious],
    );
    await delivery().deliverRun(byPrevious);
    await Promise.all([delivery().deliverRun(unposted), delivery().deliverRun(unposted)]);
    expect(sent).toEqual([{ threadId: "slack:C-1:1800.1", body: "Not posted yet." }]);
    expect(await marker(unposted)).toBe(true);

    // The deferred drop, with the columns it drops put back.
    await owner.query(
      `ALTER TABLE messaging_outbound ADD COLUMN "attempts" INTEGER, ADD COLUMN "nextAttemptAt" TIMESTAMP(3)`,
    );
    await owner.query(
      `ALTER TABLE external_messages ADD COLUMN "attempts" INTEGER, ADD COLUMN "nextAttemptAt" TIMESTAMP(3),
         ADD COLUMN "lastError" TEXT, ADD COLUMN "providerReplyHandle" TEXT, ADD COLUMN "deliveredAt" TIMESTAMP(3)`,
    );
    await owner.query(migration);
    expect(
      await system.messagingOutbound.findUnique({
        where: { idempotencyKey: `team-chat-run:${byPrevious}` },
        select: { status: true, providerHandle: true, identityId: true, threadId: true },
      }),
    ).toEqual({ status: "sent", providerHandle: "", identityId: null, threadId: null });

    // A reply job still pending after the drop finds the carried row; a new relay goes out once.
    await delivery().deliverRun(byPrevious);
    await delivery().deliverRun(afterDrop);
    await delivery().deliverRun(afterDrop);
    expect(sent.map((post) => post.body)).toEqual(["Not posted yet.", "Ended after the drop."]);
  });

  it("decides a person's message on the next pass behind a full batch of digests not yet due", async () => {
    const conversationKey = `channel:digests-${randomUUID()}`;
    const judge = {
      decide: vi.fn(async (_input: { messages: Array<{ content: string }> }) => ({
        act: false,
        reason: "Nothing to add.",
      })),
    };
    await system.bot.update({
      where: { id: identity.botId },
      data: { teamChatAmbientEnabled: true },
    });
    const chat = teamChat(judge);
    const person = await runAsSystem("teamchat ambient", () =>
      bridge(chat).receive(message({ kind: "ambient", conversationKey, content: "Any update?" })),
    );
    const { externalConversationId } = await row(person.externalMessageId);
    await system.externalConversation.update({
      where: { id: externalConversationId },
      data: {
        automatedSenderPolicies: { "B-digest": { name: "Digest", mode: "rollup", rollupHours: 6 } },
      },
    });
    const judgedAt = new Date(Date.now() - 60 * 60 * 1000);
    const digest = (index: number, fields: object) => ({
      externalConversationId,
      providerEventId: `Ev-digest-${randomUUID()}`,
      kind: "ambient",
      senderId: "B-digest",
      senderName: "Digest",
      senderIsBot: true,
      content: `Build ${index} passed`,
      createdAt: new Date(Date.now() - 10 * 60 * 1000 + index),
      ...fields,
    });
    // Its last digest was decided an hour ago; 120 more wait for the period, all older than the person.
    await system.externalMessage.createMany({
      data: [
        digest(0, { status: "ignored", judgedAt }),
        ...Array.from({ length: 120 }, (_, index) => digest(index + 1, { status: "observed" })),
      ],
    });

    await chat.ambientJob(externalConversationId);

    expect(judge.decide).toHaveBeenCalledOnce();
    expect(judge.decide.mock.calls[0]![0].messages.map((m) => m.content)).toEqual(["Any update?"]);
    expect((await row(person.externalMessageId)).status).toBe("ignored");
    expect(
      await system.externalMessage.count({
        where: { externalConversationId, senderId: "B-digest", status: "observed" },
      }),
    ).toBe(120);
    const next = await owner.query<{ run_at: Date }>(
      `select run_at from graphile_worker._private_jobs where key = $1`,
      [`team_chat.ambient:${externalConversationId}`],
    );
    expect(next.rows[0]?.run_at.getTime()).toBe(judgedAt.getTime() + 6 * 60 * 60 * 1000);
  });

  it("decides a quiet conversation's ambient messages in one queued job", async () => {
    const conversationKey = `channel:ambient-${randomUUID()}`;
    const judge = { decide: vi.fn(async () => ({ act: true, reason: "Asked about a date." })) };
    await system.bot.update({
      where: { id: identity.botId },
      data: { teamChatAmbientEnabled: true },
    });
    const chat = teamChat(judge);
    const first = await runAsSystem("teamchat ambient", () =>
      bridge(chat).receive(message({ kind: "ambient", conversationKey, content: "Morning" })),
    );
    const second = await runAsSystem("teamchat ambient", () =>
      bridge(chat).receive(
        message({ kind: "ambient", conversationKey, content: "When does it ship?" }),
      ),
    );
    const { externalConversationId } = await row(first.externalMessageId);
    const decision = await job(`team_chat.ambient:${externalConversationId}`);
    expect(decision?.queue_name).toBe(`team_chat.ambient:${externalConversationId}`);

    await chat.ambientJob(externalConversationId);
    const [morning, question] = [
      await row(first.externalMessageId),
      await row(second.externalMessageId),
    ];
    expect(question.batchContext).toContain("Morning");
    const stored = await owner.query(
      'SELECT "batchContext", "engagementReason" FROM external_messages WHERE id = $1',
      [question.id],
    );
    expect(stored.rows[0]).toEqual({
      batchContext: expect.stringMatching(/^rkz1:/),
      engagementReason: expect.stringMatching(/^rkz1:/),
    });
    expect({
      judged: judge.decide.mock.calls.length,
      morning: morning.status,
      question: question.status,
      run: continued.includes(question.runId!),
    }).toEqual({ judged: 1, morning: "ignored", question: "running", run: true });
  });

  describe("in a channel that gives each person their own bot", () => {
    const workspaceId = `T-${randomUUID()}`;
    const installationId = randomUUID();
    const channelKey = `${installationId}:C1`;
    const people: Array<Awaited<ReturnType<typeof provisionMessagingIdentity>>> = [];
    let channelId: string;

    /** Someone with their own account and bot, who linked this workspace unless told otherwise. */
    async function person(link: { installationId?: string | null; botId?: string } = {}) {
      const from = `${workspaceId}:U${people.length}`;
      const linked = await runAsSystem("personal bot fixture", () =>
        provisionMessagingIdentity(system, { provider: "slack", address: from }),
      );
      people.push(linked);
      await system.messagingIdentity.update({
        where: { provider_address: { provider: "slack", address: from } },
        data: { installationId, ...link },
      });
      return { ...linked, from };
    }

    let sent = 1_000;
    const handle = () => {
      sent += 1;
      return `${workspaceId}:1700.${sent}`;
    };

    /** One Slack delivery, routed and received as the runtime does. */
    async function deliver(
      from: string,
      message: Partial<MessagingInboundMessage> & { handle: string },
      history: TeamChatInboundMessage[] = [],
    ) {
      const event: MessagingInboundMessage = {
        type: "message",
        provider: "slack",
        workspaceId,
        installationId,
        installationBotId: identity.botId,
        conversationKey: channelKey,
        threadId: `slack~${installationId}:C1`,
        isDirect: false,
        from,
        fromLabel: "Lee",
        channelName: "launch",
        participants: [],
        content: "Does that work for me?",
        mediaUrl: null,
        kind: "mention",
        replyThreadId: "1700.1",
        ...message,
      };
      return runAsSystem("personal bot delivery", async () => {
        const channel = await workspaceChannelBot(system, {
          ...event,
          workspaceId,
          installationBotId: identity.botId,
        });
        const receiving = new TeamChatBridge({
          prisma: system,
          teamChat: teamChat(),
          jobs,
          fetchThreadHistory: async (asked) =>
            history.map((earlier) => ({
              ...earlier,
              conversationKey: asked.conversationKey,
              conversationId: asked.conversationId,
              rereadThread: asked.rereadThread,
            })),
          providerId: "slack",
          botId: channel.botId,
          workspaceId,
        });
        const received = await receiving.receive(toTeamChatInbound({ ...event, ...channel })!);
        return { botId: channel.botId, ...(await row(received.externalMessageId)) };
      });
    }

    const runsFor = (eventId: string) =>
      system.externalMessage.count({ where: { providerEventId: eventId, runId: { not: null } } });

    beforeAll(async () => {
      await system.messagingInstallation.create({
        data: {
          id: installationId,
          provider: "slack",
          workspaceId,
          workspaceName: "Example",
          spaceId: identity.spaceId,
          userId: identity.userId,
          botId: identity.botId,
          ciphertext: "test",
        },
      });
      const channel = await system.externalConversation.create({
        data: {
          provider: "slack",
          workspaceId,
          externalKey: channelKey,
          conversationId: `slack~${installationId}:C1`,
          personalBots: true,
          spaceId: identity.spaceId,
          botId: identity.botId,
          userId: identity.userId,
          thread: { create: { spaceId: identity.spaceId, userId: identity.userId } },
        },
      });
      channelId = channel.id;
    });

    afterAll(async () => {
      await system.organization.deleteMany({
        where: { id: { in: people.map(({ spaceId }) => spaceId) } },
      });
      await system.user.deleteMany({ where: { id: { in: people.map(({ userId }) => userId) } } });
    });

    it("answers two people in one thread as their own bots, also without a mention", async () => {
      const lee = await person();
      const ada = await person();
      const byLee = await deliver(lee.from, { handle: handle() });
      const byAda = await deliver(ada.from, { handle: handle() });
      const later = { kind: "ambient" as const, content: "Thursday then" };
      const followUp = await deliver(lee.from, { handle: handle(), ...later });
      const elsewhere = await deliver(lee.from, {
        handle: handle(),
        ...later,
        replyThreadId: "1800.1",
      });
      expect([byLee.botId, byAda.botId, followUp.botId, elsewhere.botId]).toEqual([
        lee.botId,
        ada.botId,
        lee.botId,
        identity.botId,
      ]);
      expect(followUp.externalConversationId).toBe(byLee.externalConversationId);
      expect(byAda.externalConversationId).not.toBe(byLee.externalConversationId);
      const conversation = await system.externalConversation.findUniqueOrThrow({
        where: { id: byLee.externalConversationId },
      });
      expect(conversation).toMatchObject({ userId: lee.userId, teamChatAmbientEnabled: true });
      expect(followUp.status).toBe("observed");
      const fromOwner = await runAsSystem("personal bot sender", () =>
        teamChatRunFromOwner(system, {
          externalConversationId: byLee.externalConversationId,
          sourceClientNonce: teamChatRunClientNonce("slack", byLee.providerEventId),
        }),
      );
      expect(fromOwner).toBe(true);
    });

    it("keeps everyone else with the channel's bot", async () => {
      const lee = await person();
      const teammate = await person();
      await system.bot.update({
        where: { id: teammate.botId },
        data: { conversationMode: "private" },
      });
      await system.messagingIdentity.delete({
        where: { provider_address: { provider: "slack", address: teammate.from } },
      });
      // Linked to a teammate's private bot, as members of its Space may.
      const borrowing = await person({ botId: teammate.botId });
      const elsewhere = await person({ installationId: null });
      const deactivated = await person();
      await system.user.update({
        where: { id: deactivated.userId },
        data: { deactivatedAt: new Date() },
      });
      const unlinked = `${workspaceId}:U-unlinked`;
      for (const from of [borrowing.from, elsewhere.from, deactivated.from, unlinked]) {
        const answered = await deliver(from, { handle: handle() });
        expect(answered).toMatchObject({
          botId: identity.botId,
          externalConversationId: channelId,
        });
      }
      await system.externalConversation.update({
        where: { id: channelId },
        data: { personalBots: false },
      });
      expect((await deliver(lee.from, { handle: handle() })).botId).toBe(identity.botId);
      await system.externalConversation.update({
        where: { id: channelId },
        data: { personalBots: true },
      });
    });

    it("answers a repeated delivery and an edit that adds the mention once", async () => {
      const lee = await person();
      const repeated = { handle: handle() };
      const first = await deliver(lee.from, repeated);
      expect((await deliver(lee.from, repeated)).id).toBe(first.id);
      expect(await runsFor(repeated.handle)).toBe(1);
      // The channel's bot has since read it as thread history, which a redelivery must not wake.
      await system.externalMessage.create({
        data: {
          externalConversationId: channelId,
          providerEventId: repeated.handle,
          kind: "ambient",
          senderId: lee.from,
          senderName: "Lee",
          content: "Does that work for me?",
          status: "ignored",
          engagementReason: "thread_history",
          judgedAt: new Date(),
        },
      });
      expect((await deliver(lee.from, repeated)).id).toBe(first.id);
      expect(await runsFor(repeated.handle)).toBe(1);

      // Read by the channel's bot before the mention was added, and not answered.
      const edited = { handle: handle() };
      const before = await deliver(lee.from, { ...edited, kind: "ambient", replyThreadId: "9.1" });
      expect(before.externalConversationId).toBe(channelId);
      const edit = { ...edited, editId: "1700.9", replyThreadId: "9.1" };
      expect((await deliver(lee.from, edit)).botId).toBe(lee.botId);
      expect((await deliver(lee.from, edit)).botId).toBe(lee.botId);
      expect((await row(before.id)).status).toBe("ignored");
      expect(await runsFor(edited.handle)).toBe(1);

      // Already answered by the channel's bot or one of its routines: it stays there.
      for (const data of [
        { status: "delivered" },
        { status: "ignored", engagementReason: "message_routine_wake" },
      ]) {
        const answered = { handle: handle(), replyThreadId: "9.2" };
        const copy = await deliver(lee.from, { ...answered, kind: "ambient" });
        await system.externalMessage.update({ where: { id: copy.id }, data });
        const late = await deliver(lee.from, { ...answered, editId: "1700.9" });
        expect(late.id).toBe(copy.id);
        expect(await runsFor(answered.handle)).toBe(0);
      }
    });

    it("reads what others wrote in the thread, by name, but not its own answers", async () => {
      const lee = await person();
      const replyThreadId = "1700.2";
      const unlinked = `${workspaceId}:U-unlinked`;
      await deliver(unlinked, { handle: handle(), replyThreadId });
      const first = await deliver(lee.from, { handle: handle(), replyThreadId });
      const [answer, since] = [
        { senderId: "app", senderName: "Scout", senderIsBot: true, content: "Shall I book it?" },
        { senderId: "app", senderName: "Iris", senderIsBot: true, content: "Thursday is free." },
      ].map((post) =>
        message({ ...post, eventId: handle(), workspaceId, kind: "ambient", replyThreadId }),
      ) as [TeamChatInboundMessage, TeamChatInboundMessage];
      const { thread } = await system.externalConversation.findUniqueOrThrow({
        where: { id: first.externalConversationId },
        include: { thread: true },
      });
      const { id: sourceMessageId } = await system.message.create({
        data: {
          threadId: thread!.id,
          seq: 1_000,
          role: "bot",
          botId: lee.botId,
          runId: first.runId,
          blocks: [{ kind: "text", text: answer.content }],
        },
      });
      await system.messagingOutbound.create({
        data: {
          idempotencyKey: `external-message:${first.id}`,
          kind: "team",
          threadId: `slack~${installationId}:C1:${replyThreadId}`,
          body: answer.content,
          status: "sent",
          providerHandle: answer.eventId.split(":")[1],
          sourceMessageId,
        },
      });
      const read = async (threadId: string) =>
        (await system.message.findMany({ where: { threadId } })).map(({ blocks }) =>
          JSON.stringify(blocks),
        );
      const times = (lines: string[], text: string) =>
        lines.filter((line) => line.includes(text)).length;

      const yes = { handle: handle(), replyThreadId, content: "yes, book it" };
      await deliver(lee.from, { ...yes, kind: "ambient" }, [answer, since]);
      const lees = await read(thread!.id);
      expect(times(lees, answer.content)).toBe(1);
      expect(times(lees, "Slack message from Iris:")).toBe(1);

      // The channel's bot already knew this thread, but heard none of it. It reads it for a mention.
      const channel = await system.thread.findFirstOrThrow({
        where: { externalConversationId: channelId },
      });
      const untagged = { handle: handle(), replyThreadId, kind: "ambient" as const };
      await deliver(unlinked, untagged, [answer, since]);
      expect(times(await read(channel.id), since.content)).toBe(0);
      await deliver(unlinked, { handle: handle(), replyThreadId }, [answer, since]);
      const channels = await read(channel.id);
      expect(times(channels, "Slack message from Scout:")).toBe(1);
      expect(times(channels, "Slack message from Iris:")).toBe(1);
    });

    it("shows the judge a bot's question only when nobody wrote after it", async () => {
      const lee = await person();
      const decide = vi.fn(async (_input: { messages: Array<{ content: string }> }) => ({
        act: false,
      }));
      const chat = new TeamChat({
        prisma: system,
        events,
        jobs,
        judge: { decide },
        isInstallationActive: async () => true,
        ambientDebounceMs: 0,
      });
      const judgedAfter = async (replyThreadId: string, between?: "untagged" | "tagged") => {
        await deliver(lee.from, { handle: handle(), replyThreadId });
        const line = { workspaceId, kind: "ambient" as const, replyThreadId };
        const history = [
          message({ ...line, eventId: handle(), senderIsBot: true, content: "Shall I book it?" }),
        ];
        if (between === "untagged")
          history.push(message({ ...line, eventId: handle(), content: "Lunch at noon?" }));
        if (between === "tagged") await deliver(lee.from, { handle: handle(), replyThreadId });
        const yes = { handle: handle(), replyThreadId, content: "yes, works for me" };
        const { externalConversationId } = await deliver(
          lee.from,
          { ...yes, kind: "ambient" },
          history,
        );
        await chat.ambientJob(externalConversationId);
        return decide.mock.lastCall?.[0].messages.map(({ content }) => content);
      };
      expect(await judgedAfter("1700.4")).toEqual(["Shall I book it?", "yes, works for me"]);
      expect(await judgedAfter("1700.5", "untagged")).toEqual(["yes, works for me"]);
      expect(await judgedAfter("1700.6", "tagged")).toEqual(["yes, works for me"]);
      expect(decide).toHaveBeenCalledTimes(3);
    });

    it("answers a tag that a later message's thread history recorded first", async () => {
      const lee = await person();
      const tag = { handle: handle(), replyThreadId: "1700.3" };
      const earlier = message({
        eventId: tag.handle,
        workspaceId,
        kind: "ambient",
        replyThreadId: tag.replyThreadId,
        senderId: lee.from,
      });
      await deliver(lee.from, { handle: handle(), replyThreadId: tag.replyThreadId }, [earlier]);
      await deliver(lee.from, tag);
      await deliver(lee.from, tag);
      expect(await runsFor(tag.handle)).toBe(1);
    });

    it("lists a personal conversation only for its person", async () => {
      const lee = await person();
      const { externalConversationId } = await deliver(lee.from, { handle: handle() });
      const listed = (userId: string) =>
        runAsSystem("list conversations", async () =>
          (await createExternalConversationRepos(system).listForSpaces([lee.spaceId], userId)).map(
            ({ id }) => id,
          ),
        );
      expect(await listed(lee.userId)).toEqual([externalConversationId]);
      // An owner of the Space sees every bot's channels, but not this.
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId: lee.spaceId,
          userId: identity.userId,
          role: "owner",
          createdAt: new Date(),
        },
      });
      const membership = { spaceId: lee.spaceId, userId: identity.userId };
      await system.spaceMember.updateMany({ where: membership, data: { role: "owner" } });
      expect(await system.spaceMember.count({ where: { ...membership, role: "owner" } })).toBe(1);
      expect(await listed(identity.userId)).toEqual([]);
    });

    it("keeps the choice when an older app saves something else", async () => {
      const policy = {
        teamChatAmbientEnabled: false,
        teamChatRules: "Be brief.",
        automatedSenderPolicies: {},
      };
      const actor = { ...identity, email: "owner@example.test", isDeploymentOwner: false };
      const repos = createExternalConversationRepos(system);
      await runAsSystem("save", () => repos.updatePolicy(actor, channelId, policy));
      expect(
        await system.externalConversation.findUniqueOrThrow({ where: { id: channelId } }),
      ).toMatchObject({ personalBots: true, teamChatRules: "Be brief." });
      await runAsSystem("save", () =>
        repos.updatePolicy(actor, channelId, { ...policy, personalBots: false }),
      );
      expect(
        (await system.externalConversation.findUniqueOrThrow({ where: { id: channelId } }))
          .personalBots,
      ).toBe(false);
    });
  });
});
