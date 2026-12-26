import { randomUUID } from "node:crypto";
import type { Actor, MessageBlock, PageEditInput, RunTrigger } from "@rakazo/contracts";
import { RUN_TRIGGERS } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  claimSteering,
  createDb,
  createThreadEvents,
  finalizeRun,
  IsolationError,
  pauseRunForInput,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  storedMessageBlocks,
  turnPageEdit,
} from "@rakazo/db";
import { pageSourceMarks } from "@rakazo/page-kit/page-marks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as consent from "../account/ai-consent.js";
import type { RouterDeps } from "../router.js";
import { sendAsUser } from "../threads/thread-send.js";
import { PageSpotsChangedError } from "./page-edit.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

const page = (first: string, above = "") =>
  `export default function Plan() {
  return (
    <Page title="Plan">${above}
      <Text>${first}</Text>
      <Text>Second</Text>
    </Page>
  );
}
`;

describe.skipIf(!enabled)("sending comments on a page (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let owner: Actor;
  let botId: string;
  let threadId: string;
  let pageId: string;
  let deps: RouterDeps;
  const people: Actor[] = [];

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  async function person() {
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `edit-${randomUUID()}` }),
    );
    const actor = { spaceId: identity.spaceId, userId: identity.userId } as Actor;
    people.push(actor);
    return { actor, botId: identity.botId, threadId: identity.threadId };
  }
  beforeEach(async () => {
    ({ actor: owner, botId, threadId } = await person());
    deps = {
      prisma,
      events: createThreadEvents(prisma, undefined, { catchUpMs: 20 }),
      jobs: { enqueue: vi.fn(), cancel: vi.fn(), close: async () => undefined },
      secrets: { load: vi.fn() },
      sandbox: {},
      env: { agentRuntime: "scripted" },
    } as unknown as RouterDeps;
    const saved = await system.page.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        botId,
        title: "Plan",
        versions: {
          create: { version: 1, title: "Plan", source: page("First"), code: "", abilities: [] },
        },
      },
    });
    pageId = saved.id;
  });
  afterEach(async () => {
    for (const { spaceId, userId } of people.splice(0)) {
      await system.page.deleteMany({ where: { userId } });
      await system.messagingIdentity.deleteMany({ where: { userId } });
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
    }
  });
  afterAll(async () => {
    await close?.();
  });

  async function commentOn(text: string, source = page("First")): Promise<PageEditInput> {
    const start = source.indexOf(`<Text>${text}`);
    const mark = (await pageSourceMarks(source)).find((item) => item.start === start)!;
    return {
      pageId,
      spots: [{ start: mark.start, end: mark.end, hash: mark.hash, text }],
    };
  }
  type Sent = Partial<Parameters<typeof sendAsUser>[2]> & { pageEdit?: PageEditInput };
  const send = ({ pageEdit: fromPage, ...input }: Sent, actor = owner) =>
    runAsTenant(actor, () =>
      sendAsUser(deps, actor, { botId, text: "Shorter, please", fromPage, ...input }),
    );
  async function saveVersion(source: string) {
    await system.pageVersion.create({
      data: { pageId, version: 2, title: "Plan", source, code: "", abilities: [] },
    });
    await system.page.update({ where: { id: pageId }, data: { currentVersion: 2 } });
  }
  const sentMessages = async () =>
    (
      await system.message.findMany({
        where: { threadId, role: "user" },
        orderBy: { seq: "asc" },
        select: { id: true, blocks: true, runId: true },
      })
    ).map((message) => ({ ...message, blocks: storedMessageBlocks(message) as MessageBlock[] }));
  async function busyRun() {
    const task = await system.task.create({
      data: { ...owner, botId, threadId, prompt: "Work", status: "running" },
    });
    return system.run.create({
      data: {
        ...owner,
        botId,
        threadId,
        taskId: task.id,
        status: "running",
        trigger: "user",
        startedAt: new Date(),
        leaseOwner: "worker-1",
        leaseFence: 1,
      },
    });
  }
  const claim = (runId: string, chat = threadId) =>
    runAsTenant(owner, () =>
      claimSteering(prisma, {
        threadId: chat,
        botId,
        runId,
        leaseOwner: "worker-1",
        leaseFence: 1,
        seenIds: [],
      }),
    );

  it("carries the commented places in the message that starts the turn", async () => {
    const pageEdit = await commentOn("First");
    await send({ pageEdit });
    const [message] = await sentMessages();
    expect(message!.blocks).toContainEqual({ kind: "page_edit", version: 1, ...pageEdit });
    const run = await system.run.findUniqueOrThrow({ where: { id: message!.runId! } });
    expect(run.sourceMessageId).toBe(message!.id);
  });

  it("follows a part that moved, and sends nothing when one is gone or changed", async () => {
    const pageEdit = await commentOn("First");
    const both = { pageId, spots: [...pageEdit.spots, ...(await commentOn("Second")).spots] };
    const moved = page("First", "\n      <Text>New on top</Text>");
    await saveVersion(moved);
    await send({ pageEdit });
    expect((await sentMessages())[0]!.blocks[0]).toMatchObject({
      version: 2,
      spots: [{ start: moved.indexOf("<Text>First") }],
    });

    await system.pageVersion.updateMany({
      where: { pageId, version: 2 },
      data: { source: page("Changed") },
    });
    await expect(send({ pageEdit: both })).rejects.toBeInstanceOf(PageSpotsChangedError);
    expect(await sentMessages()).toHaveLength(1);
  });

  it("asks to pick again on a page whose places take too long to find", async () => {
    const pageEdit = await commentOn("First");
    const links = Array.from(
      { length: 800 },
      (_, i) =>
        `const C${i} = () => <Section><Text>Hi ${i}</Text>${i ? `<C${i - 1} />` : ""}</Section>;`,
    );
    await saveVersion(
      `${links.join("\n")}\n${page("First").replace("<Text>First", "<C799 /><Text>First")}`,
    );
    await expect(send({ pageEdit })).rejects.toBeInstanceOf(PageSpotsChangedError);
  });

  it("makes one message of a repeated send, also once the page has changed", async () => {
    const pageEdit = await commentOn("First");
    await send({ pageEdit, clientNonce: "comments-1" });
    await saveVersion(page("Changed"));
    await send({ pageEdit, clientNonce: "comments-1" });
    expect(await sentMessages()).toHaveLength(1);
  });

  it("refuses anyone but the page's owner, who comments only from the page's chat", async () => {
    const other = await person();
    const pageEdit = await commentOn("First");
    await system.page.update({ where: { id: pageId }, data: { visibility: "link" } });
    await expect(send({ pageEdit, botId: other.botId }, other.actor)).rejects.toBeInstanceOf(
      IsolationError,
    );
    await system.page.update({ where: { id: pageId }, data: { botId: null } });
    await expect(send({ pageEdit })).rejects.toBeInstanceOf(IsolationError);
    expect(await sentMessages()).toHaveLength(0);
  });

  const texts = (claimed: Awaited<ReturnType<typeof claim>>) => claimed.map((item) => item.text);
  async function finish(runId: string) {
    const { taskId } = await system.run.findUniqueOrThrow({ where: { id: runId } });
    const attempt = await system.attempt.create({ data: { runId, fence: 1, status: "running" } });
    const done = await runAsTenant(owner, () =>
      finalizeRun(prisma, {
        spaceId: owner.spaceId,
        threadId,
        botId,
        runId,
        taskId,
        attemptId: attempt.id,
        leaseOwner: "worker-1",
        leaseFence: 1,
        outcome: "completed",
        blocks: [{ kind: "text", text: "Done." }],
      }),
    );
    const next = (done as { continuationRunId: string | null }).continuationRunId;
    if (next) await start(next);
    return next;
  }
  const start = (id: string) =>
    system.run.update({
      where: { id },
      data: { status: "running", leaseOwner: "worker-1", leaseFence: 1 },
    });
  const limitOf = async (runId: string) => {
    const edit = await runAsTenant(owner, () => turnPageEdit(prisma, runId));
    return edit && edit !== "unreadable" ? edit.spots.map((spot) => spot.text) : edit;
  };

  it("gives comments sent to a busy bot turns of their own, and it every other message", async () => {
    const working = await busyRun();
    await send({ text: "Before" });
    await send({ text: "Comment", pageEdit: await commentOn("First") });
    await send({ text: "Comment two", pageEdit: await commentOn("Second") });
    await send({ text: "After" });
    expect(texts(await claim(working.id))).toEqual(["Before", "After"]);
    expect(await limitOf(working.id)).toBeNull();

    const first = (await finish(working.id))!;
    expect(texts(await claim(first))).toEqual([expect.stringContaining("Comment")]);
    expect(await limitOf(first)).toEqual(["First"]);
    const second = (await finish(first))!;
    expect(texts(await claim(second))).toEqual([expect.stringContaining("Comment two")]);
    expect(await limitOf(second)).toEqual(["Second"]);
    expect(await finish(second)).toBeNull();
  });

  it("lets a message sent after comments join their turn, which stays limited", async () => {
    await send({ pageEdit: await commentOn("First") });
    const runId = (await sentMessages())[0]!.runId!;
    await start(runId);
    await send({ text: "In blue" });
    await send({ text: "More", pageEdit: await commentOn("Second") });
    expect(texts(await claim(runId))).toEqual(["In blue"]);
    expect(await limitOf(runId)).toEqual(["First"]);
  });

  it("keeps the limit when a picture answers the question of a comment turn", async () => {
    await send({ pageEdit: await commentOn("First") });
    const runId = (await sentMessages())[0]!.runId!;
    await start(runId);
    const attempt = await system.attempt.create({ data: { runId, fence: 1, status: "running" } });
    await runAsTenant(owner, () =>
      pauseRunForInput(prisma, {
        spaceId: owner.spaceId,
        threadId,
        botId,
        runId,
        attemptId: attempt.id,
        leaseOwner: "worker-1",
        leaseFence: 1,
        blocks: [{ kind: "ask", text: "Which picture?", status: "pending" }],
      }),
    );
    const picture = await system.artifact.create({
      data: {
        ...owner,
        botId,
        name: "photo.png",
        mimeType: "image/png",
        size: 10,
        storageKey: `test/${randomUUID()}`,
        hash: "0",
      },
    });
    const [asked] = await sentMessages();
    const keepBlocks = (blocks: unknown) =>
      system.message.update({
        where: { id: asked!.id },
        data: { blocks: blocks as Prisma.InputJsonValue },
      });
    // Comments that cannot be read never turn into a turn without a limit.
    await keepBlocks([{ kind: "page_edit" }]);
    const answerWith = () => send({ text: "", artifactIds: [picture.id] });
    await expect(answerWith()).rejects.toBeInstanceOf(PageSpotsChangedError);
    await keepBlocks(asked!.blocks);
    await answerWith();
    const answer = (await sentMessages()).at(-1)!;
    expect(answer.runId).not.toBe(runId);
    expect(await limitOf(answer.runId!)).toEqual(["First"]);
  });

  it("limits the turn a helper's result wakes", async () => {
    await send({ pageEdit: await commentOn("First") });
    const { runId } = (await sentMessages())[0]!;
    const helper = await busyRun();
    const link = (id: string, delegatedFromRunId: string) =>
      system.run.update({ where: { id }, data: { delegatedFromRunId } });
    await link(helper.id, runId!);
    const result = await busyRun();
    await link(result.id, helper.id);
    expect(await limitOf(result.id)).toEqual(["First"]);
  });

  describe("every way a turn can start", () => {
    const NEW = "a request of its own";
    type Asked = { id: string; cardId: string };
    type Started = Partial<Prisma.RunUncheckedCreateInput>;
    const chat = () => ({ ...owner, botId, threadId });
    let count = 0;
    async function startTurn(trigger: RunTrigger, data: Started = {}, where = chat()) {
      const task = await system.task.create({ data: { ...where, prompt: "Go", status: "queued" } });
      return system.run.create({
        data: { ...where, taskId: task.id, status: "queued", trigger, ...data },
      });
    }
    const say = (data: Partial<Prisma.MessageUncheckedCreateInput>) =>
      system.message.create({
        data: { threadId, seq: 1_000 + ++count, role: "user", blocks: [], ...data },
      });
    const key = (runId: string, tool: string) => `${runId}:${tool}:${randomUUID()}`;
    const jobs = {
      purchase: ({ id }: Asked) =>
        system.purchase.create({
          data: {
            ...chat(),
            operationKey: key(id, "request_purchase"),
            threadGeneration: 0,
            provider: "test",
            remoteId: randomUUID(),
            merchantName: "Shop",
            merchantUrl: "https://shop.example.test",
            amount: 100,
            currency: "usd",
            status: "approved",
          },
        }),
      cloudAgent: ({ id }: Asked) =>
        system.cloudAgent.create({
          data: {
            ...chat(),
            operationKey: key(id, "cloud_agent_launch"),
            providerKey: "test",
            title: "Task",
            launchRequest: {},
          },
        }),
      video: ({ id }: Asked) =>
        system.externalEffect.create({
          data: {
            spaceId: owner.spaceId,
            runId: id,
            kind: "media.video",
            idempotencyKey: `media:${id}:0`,
            status: "completed",
            request: {},
          },
        }),
      call: ({ id }: Asked) =>
        system.phoneCall.create({
          data: {
            ...chat(),
            id: randomUUID(),
            runId: id,
            provider: "test",
            toNumber: "+15555550100",
            toLabel: "Shop",
            goal: "Ask",
            status: "ended",
            streamTokenHash: "0",
            maxSeconds: 60,
          },
        }),
    };
    /**
     * What each kind of turn stores when a turn that comments started leads to it. A new kind does
     * not compile until it is decided here, and in the lookup itself.
     */
    const WAYS: Record<RunTrigger, typeof NEW | ((asked: Asked) => Promise<Started>)> = {
      user: async ({ cardId }) => ({ clientNonce: `mcp-connected:${cardId}:${randomUUID()}` }),
      follow_up: async ({ cardId }) => ({ clientNonce: `app-connected:${cardId}` }),
      spawn: async ({ id }) => ({ clientNonce: `spawn:${key(id, "spawn_bot")}` }),
      helper: async ({ id }) => ({ delegatedFromRunId: id }),
      helper_result: async ({ id }) => ({ delegatedFromRunId: id }),
      purchase: async (asked) => ({
        clientNonce: `purchase-wake:${(await jobs.purchase(asked)).id}:approved`,
      }),
      cloud_agent: async (asked) => ({
        clientNonce: `cloud-agent-wake-run:${(await jobs.cloudAgent(asked)).id}:0`,
      }),
      media: async (asked) => ({ clientNonce: `media-wake:${(await jobs.video(asked)).id}` }),
      phone_call: async (asked) => ({
        clientNonce: `phone-call-wake:${(await jobs.call(asked)).id}`,
      }),
      bot_message: async ({ id }) => {
        const other = await person();
        const theirs = await say({
          threadId: other.threadId,
          clientNonce: `agent-message:${key(id, "message_agent")}`,
        });
        const { actor, ...where } = other;
        const there = await startTurn(
          "bot_message",
          { sourceMessageId: theirs.id },
          { ...actor, ...where },
        );
        // What the other person's bot does for them is not limited by comments of ours.
        expect(await runAsTenant(actor, () => turnPageEdit(prisma, there.id))).toBeNull();
        const reply = await say({ clientNonce: `agent-message:${key(there.id, "message_agent")}` });
        return { sourceMessageId: reply.id };
      },
      routine: NEW,
      resume: NEW,
      reaction: NEW,
      call_end: NEW,
      skill: NEW,
      webhook: NEW,
      messaging: NEW,
      created: NEW,
      tickets: NEW,
    };
    async function asked(comments: boolean): Promise<Asked> {
      // An earlier turn still at work would take the message instead of a new one.
      await system.run.updateMany({ where: { threadId }, data: { status: "completed" } });
      await send(comments ? { pageEdit: await commentOn("First") } : { text: "Hello" });
      const id = (await sentMessages()).findLast((message) => message.runId)!.runId!;
      const card = await say({ role: "bot", botId, runId: id });
      return { id, cardId: card.id };
    }

    it.each(RUN_TRIGGERS)("%s", async (trigger) => {
      const way = WAYS[trigger];
      expect(await limitOf((await startTurn(trigger)).id)).toEqual(
        way === NEW || ["user", "follow_up", "bot_message"].includes(trigger) ? null : "unreadable",
      );
      if (way === NEW) return;
      const ordinary = await startTurn(trigger, await way(await asked(false)));
      expect(await limitOf(ordinary.id)).toBeNull();
      const limited = await startTurn(trigger, await way(await asked(true)));
      expect(await limitOf(limited.id)).toEqual(["First"]);
      // Also inside a transaction, which has its own way across Spaces.
      const edit = await runAsTenant(owner, () =>
        prisma.$transaction((tx) => turnPageEdit(tx, limited.id)),
      );
      expect(edit).toMatchObject({ pageId });
    });

    it("goes back to the first turn however many lie between", async () => {
      const farFrom = async (turn: string) => {
        for (let count = 0; count < 20; count += 1)
          turn = (await startTurn("helper", { delegatedFromRunId: turn })).id;
        return turn;
      };
      expect(await limitOf(await farFrom((await asked(false)).id))).toBeNull();
      expect(await limitOf(await farFrom((await asked(true)).id))).toEqual(["First"]);
      const [one, other] = [await startTurn("helper"), await startTurn("helper")];
      const link = (id: string, delegatedFromRunId: string) =>
        system.run.update({ where: { id }, data: { delegatedFromRunId } });
      await link(one.id, other.id);
      await link(other.id, one.id);
      expect(await limitOf(one.id)).toBe("unreadable");
    });

    it("counts a job, card or turn that is gone as unreadable", async () => {
      const gone: [RunTrigger, Started][] = [
        ["user", { clientNonce: "mcp-connected:gone:1" }],
        ["purchase", { clientNonce: "purchase-wake:gone:approved" }],
        ["cloud_agent", { clientNonce: "cloud-agent-wake-run:gone:0" }],
        ["media", { clientNonce: "media-wake:gone" }],
        ["phone_call", { clientNonce: "phone-call-wake:gone" }],
        ["spawn", { clientNonce: "spawn:gone:spawn_bot:0" }],
        ["helper_result", { delegatedFromRunId: "gone" }],
      ];
      for (const [trigger, data] of gone)
        expect(await limitOf((await startTurn(trigger, data)).id)).toBe("unreadable");
    });
  });

  it("asks the bot that made the page, alone, when the chat is a group", async () => {
    const bot = await system.bot.findUniqueOrThrow({ where: { id: botId } });
    const other = await system.bot.create({
      data: { spaceId: owner.spaceId, userId: owner.userId, name: "Ben", color: bot.color },
    });
    const group = await system.chatGroup.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Crew",
        members: { create: [{ botId }, { botId: other.id }] },
        thread: { create: { spaceId: owner.spaceId, userId: owner.userId } },
      },
      include: { thread: true },
    });
    await system.page.update({ where: { id: pageId }, data: { groupId: group.id } });
    await send({ botId: undefined, groupId: group.id, pageEdit: await commentOn("First") });
    const runs = await system.run.findMany({ where: { threadId: group.thread!.id } });
    expect(runs.map((run) => run.botId)).toEqual([botId]);

    // While it works on them it takes what comes after, but no more comments.
    await system.run.update({
      where: { id: runs[0]!.id },
      data: { status: "running", leaseOwner: "worker-1", leaseFence: 1 },
    });
    const toGroup = { botId: undefined, groupId: group.id };
    await send({ ...toGroup, pageEdit: await commentOn("Second") });
    await send({ ...toGroup, text: "After", mentions: [{ kind: "bot", id: botId }] });
    expect(texts(await claim(runs[0]!.id, group.thread!.id))).toEqual(["After"]);
    expect(await system.steeringMessage.count({ where: { botId, claimedAt: null } })).toBe(1);
  });

  it("sends nothing until AI data sharing is allowed", async () => {
    Object.assign(deps.env, {
      agentRuntime: "pi",
      deploymentModelConfigured: true,
      defaultProvider: "openai",
      defaultModel: "example-model",
      openaiApiKey: "placeholder",
    });
    await expect(send({ pageEdit: await commentOn("First") })).rejects.toMatchObject({
      code: "AI_CONSENT_REQUIRED",
    });
    expect(await sentMessages()).toHaveLength(0);
  });

  it("sends while a service the bot runs without stays declined", async () => {
    const recipient = { key: "backup", name: "Backup", use: "model", detail: "Messages" } as const;
    const settled = (item: object) =>
      vi.spyOn(consent, "aiConsentStatus").mockResolvedValue({
        scope: "space",
        version: "v1",
        privacyUrl: "https://example.test",
        recipients: [{ ...recipient, allowed: false, ...item }],
      });
    settled({ optional: true, declined: false });
    await expect(send({ pageEdit: await commentOn("First") })).rejects.toMatchObject({
      code: "AI_CONSENT_REQUIRED",
    });
    settled({ optional: true, declined: true });
    await send({ pageEdit: await commentOn("First") });
    expect(await sentMessages()).toHaveLength(1);
    vi.restoreAllMocks();
  });
});
