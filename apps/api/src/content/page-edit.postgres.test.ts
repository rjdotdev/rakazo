import { randomUUID } from "node:crypto";
import type { Actor, MessageBlock, PageEditInput } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  claimSteering,
  createDb,
  createThreadEvents,
  finalizeRun,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  storedMessageBlocks,
} from "@rakazo/db";
import { pageSourceMarks } from "@rakazo/page-kit/page-edit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

  function commentOn(text: string, source = page("First")): PageEditInput {
    const start = source.indexOf(`<Text>${text}`);
    const mark = pageSourceMarks(source).find((item) => item.start === start)!;
    return {
      pageId,
      spots: [{ start: mark.start, end: mark.end, hash: mark.hash, text }],
    };
  }
  const send = (input: Partial<Parameters<typeof sendAsUser>[2]>, actor = owner) =>
    runAsTenant(actor, () => sendAsUser(deps, actor, { botId, text: "Shorter, please", ...input }));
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
    const pageEdit = commentOn("First");
    await send({ pageEdit });
    const [message] = await sentMessages();
    expect(message!.blocks).toContainEqual({ kind: "page_edit", version: 1, ...pageEdit });
    const run = await system.run.findUniqueOrThrow({ where: { id: message!.runId! } });
    expect(run.sourceMessageId).toBe(message!.id);
  });

  it("follows a part that moved, and sends nothing when one is gone or changed", async () => {
    const pageEdit = commentOn("First");
    const both = { pageId, spots: [...pageEdit.spots, ...commentOn("Second").spots] };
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

  it("makes one message of a repeated send, also once the page has changed", async () => {
    const pageEdit = commentOn("First");
    await send({ pageEdit, clientNonce: "comments-1" });
    await saveVersion(page("Changed"));
    await send({ pageEdit, clientNonce: "comments-1" });
    expect(await sentMessages()).toHaveLength(1);
  });

  it("refuses anyone but the page's owner, who comments only from the page's chat", async () => {
    const other = await person();
    const pageEdit = commentOn("First");
    await system.page.update({ where: { id: pageId }, data: { visibility: "link" } });
    await expect(send({ pageEdit, botId: other.botId }, other.actor)).rejects.toBeInstanceOf(
      IsolationError,
    );
    await system.page.update({ where: { id: pageId }, data: { botId: null } });
    await expect(send({ pageEdit })).rejects.toBeInstanceOf(IsolationError);
    expect(await sentMessages()).toHaveLength(0);
  });

  it("gives comments sent to a busy bot a turn of their own, before later messages", async () => {
    const working = await busyRun();
    await send({ text: "Before" });
    await send({ text: "Comment", pageEdit: commentOn("First") });
    await send({ text: "Comment two", pageEdit: commentOn("Second") });
    await send({ text: "After" });

    const texts = (claimed: Awaited<ReturnType<typeof claim>>) => claimed.map((item) => item.text);
    expect(texts(await claim(working.id))).toEqual([expect.stringContaining("Before")]);

    const answered: string[][] = [];
    let runId = working.id;
    for (let turn = 0; turn < 3; turn += 1) {
      const { taskId } = await system.run.findUniqueOrThrow({ where: { id: runId } });
      const attempt = await system.attempt.create({
        data: { runId, fence: 1, status: "running" },
      });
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
      runId = (done as { continuationRunId: string }).continuationRunId;
      await system.run.update({
        where: { id: runId },
        data: { status: "running", leaseOwner: "worker-1", leaseFence: 1 },
      });
      answered.push(texts(await claim(runId)));
    }
    expect(answered).toEqual([
      [expect.stringContaining("Comment")],
      [expect.stringContaining("Comment two")],
      [expect.stringContaining("After")],
    ]);
    const run = await system.run.findUniqueOrThrow({ where: { id: runId } });
    expect(run.sourceMessageId).toBe((await sentMessages()).at(-1)!.id);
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
    await send({ botId: undefined, groupId: group.id, pageEdit: commentOn("First") });
    const runs = await system.run.findMany({ where: { threadId: group.thread!.id } });
    expect(runs.map((run) => run.botId)).toEqual([botId]);

    // While it works on them, it takes neither more comments nor what comes after.
    await system.run.update({
      where: { id: runs[0]!.id },
      data: { status: "running", leaseOwner: "worker-1", leaseFence: 1 },
    });
    const toGroup = { botId: undefined, groupId: group.id };
    await send({ ...toGroup, pageEdit: commentOn("Second") });
    await send({ ...toGroup, text: "After", mentions: [{ kind: "bot", id: botId }] });
    expect(await claim(runs[0]!.id, group.thread!.id)).toEqual([]);
    expect(await system.steeringMessage.count({ where: { botId, claimedAt: null } })).toBe(2);
  });

  it("sends nothing until AI data sharing is allowed", async () => {
    Object.assign(deps.env, {
      agentRuntime: "pi",
      deploymentModelConfigured: true,
      defaultProvider: "openai",
      defaultModel: "example-model",
      openaiApiKey: "placeholder",
    });
    await expect(send({ pageEdit: commentOn("First") })).rejects.toMatchObject({
      code: "AI_CONSENT_REQUIRED",
    });
    expect(await sentMessages()).toHaveLength(0);
  });
});
