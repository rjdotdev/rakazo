import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  ChatMovedError,
  createDb,
  createGroupRepos,
  createRepos,
  createThreadEvents,
  createThreadMessage,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { sourceHash } from "@rakazo/page-kit/anchors";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { askFromPage, PageAskNotAllowedError } from "./page-ask.js";
import { sendPageComments } from "./page-comments.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("asking a page's bot (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let actor: Actor;
  let botId: string;
  let deps: RouterDeps;

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  beforeEach(async () => {
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `page-ask-${randomUUID()}` }),
    );
    botId = identity.botId;
    actor = { spaceId: identity.spaceId, userId: identity.userId } as Actor;
    deps = {
      prisma,
      events: createThreadEvents(prisma, undefined, { catchUpMs: 20 }),
      jobs: { enqueue: vi.fn(), cancel: vi.fn(), close: async () => undefined },
      secrets: { load: vi.fn() },
      sandbox: {},
      env: { agentRuntime: "scripted" },
    } as unknown as RouterDeps;
  });
  afterEach(async () => {
    if (!actor) return;
    await system.page.deleteMany({ where: { userId: actor.userId } });
    await system.messagingIdentity.deleteMany({ where: { userId: actor.userId } });
    await system.organization.deleteMany({ where: { id: actor.spaceId } });
    await system.user.deleteMany({ where: { id: actor.userId } });
  });
  afterAll(async () => {
    await close?.();
  });

  const savePage = (abilities: string[], memberUserId?: string, source = "") =>
    system.page.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        botId,
        memberUserId,
        title: "Plan",
        versions: { create: { version: 1, title: "Plan", source, code: "", abilities } },
      },
    });

  it("sends the question into the page's chat and ends with the bot's reply", async () => {
    const page = await savePage(["ask"]);
    const thread = await system.thread.findFirstOrThrow({ where: { botId } });
    // As a signed-in request would, every read runs as this member.
    const events = askFromPage(deps, actor, {
      pageId: page.id,
      text: "Next step?",
      clientNonce: "nonce-0001",
    });
    const next = () => runAsTenant(actor, () => events.next());

    expect(await next()).toEqual({ done: false, value: { kind: "working" } });
    const asked = await system.message.findFirstOrThrow({
      where: { threadId: thread.id, role: "user" },
      select: { blocks: true, runId: true },
    });
    expect(asked.blocks).toEqual([{ kind: "text", text: `[Plan](page:${page.id})\nNext step?` }]);

    const answer = next();
    const reply = await createThreadMessage(system, {
      threadId: thread.id,
      role: "bot",
      botId,
      blocks: [{ kind: "text", text: "Ship the draft." }],
    });
    await system.message.update({ where: { id: reply.id }, data: { runId: asked.runId } });
    await system.run.update({ where: { id: asked.runId! }, data: { status: "completed" } });
    // A finished run writes no more events, so the reply's own change signals the end.
    await runAsTenant(actor, () =>
      deps.events.append({
        spaceId: actor.spaceId,
        threadId: thread.id,
        botId,
        type: "thread.message.updated",
        payload: { messageId: reply.id },
      }),
    );

    expect(await answer).toEqual({
      done: false,
      value: { kind: "answer", text: "Ship the draft." },
    });
    expect((await next()).done).toBe(true);
  });

  it("refuses a page whose saved version does not use askBot, sending nothing", async () => {
    const page = await savePage([]);
    const events = askFromPage(deps, actor, {
      pageId: page.id,
      text: "Next step?",
      clientNonce: "nonce-0002",
    });

    await expect(runAsTenant(actor, () => events.next())).rejects.toBeInstanceOf(
      PageAskNotAllowedError,
    );
    expect(await system.message.count({ where: { thread: { botId }, role: "user" } })).toBe(0);
  });

  it("refuses a private chat's page once its bot shares one chat again, sending nothing", async () => {
    const page = await savePage(["ask"], actor.userId);
    const events = askFromPage(deps, actor, {
      pageId: page.id,
      text: "Next step?",
      clientNonce: "nonce-0003",
    });

    await expect(runAsTenant(actor, () => events.next())).rejects.toBeInstanceOf(ChatMovedError);
    expect(await system.message.count({ where: { thread: { botId }, role: "user" } })).toBe(0);
  });

  describe("an owner's comments", () => {
    const SOURCE = `const App = () => (\n  <Page title="Plan">\n    <Text>Ship on Friday.</Text>\n    <Text>Review on Monday.</Text>\n  </Page>\n);\nexport default App;\n`;
    const textOf = (needle: string) => {
      const start = SOURCE.indexOf(needle);
      return { start, end: start + needle.length };
    };
    // `shown` is what the picked block said when it was picked, if that is no longer on the page.
    const comment = (id: string, needle: string, note: string, hash = "", shown = needle) => ({
      id,
      label: shown,
      note,
      anchor: {
        version: 1,
        ...textOf(`<Text>${needle}</Text>`),
        hash: hash || sourceHash(`<Text>${needle}</Text>`),
        component: "Text",
        occurrence: 0,
      },
    });
    const send = (pageId: string, comments: ReturnType<typeof comment>[], expectedVersion = 1) =>
      sendPageComments(deps, actor, {
        pageId,
        expectedVersion,
        comments,
        clientNonce: `nonce-${randomUUID()}`,
      });
    const saveVersion = async (pageId: string, version: number) => {
      await system.pageVersion.create({
        data: { pageId, version, title: "Plan", source: SOURCE, code: "" },
      });
      await system.page.update({ where: { id: pageId }, data: { currentVersion: version } });
    };
    const sentToBot = () => system.message.count({ where: { thread: { botId }, role: "user" } });

    it.each(
      ["queued", "running", "waiting_input"].flatMap((status) => [
        { status, group: false },
        { status, group: true },
      ]),
    )("keeps a comment separate from a $status turn (group: $group)", async ({ status, group }) => {
      const page = await savePage(["ask"], undefined, SOURCE);
      if (group) {
        const peer = await createRepos(system).createBot(actor, {
          name: "Editor",
          description: "",
          instructions: "",
          notifyOnFinish: true,
        });
        const team = await createGroupRepos(system).createGroup(actor, {
          name: "Editors",
          botIds: [botId, peer.id],
        });
        await system.page.update({ where: { id: page.id }, data: { groupId: team.id } });
      }
      const question = askFromPage(deps, actor, {
        pageId: page.id,
        text: "What's next?",
        clientNonce: "nonce-active",
      });
      await runAsTenant(actor, () => question.next());
      const prior = await system.run.findFirstOrThrow({ where: { botId } });
      await system.run.update({ where: { id: prior.id }, data: { status } });
      const comments = send(page.id, [comment("a", "Ship on Friday.", "Move to Thursday")]);
      expect((await runAsTenant(actor, () => comments.next())).value).toEqual({
        kind: "working",
      });
      const runs = await system.run.findMany({
        where: { botId },
        include: { sourceMessage: true },
      });
      expect(runs).toHaveLength(2);
      expect(runs.find((run) => run.id === prior.id)).toMatchObject({ status, pageEdit: null });
      const edit = runs.find((run) => run.id !== prior.id)!;
      expect(edit.pageEdit).toMatchObject({ pageId: page.id, version: 1 });
      expect(edit.sourceMessage?.runId).toBe(edit.id);
    });

    it("asks the bot to change only the found blocks, tells the owner which were lost, and ends with the new version", async () => {
      const page = await savePage([], undefined, SOURCE);
      const thread = await system.thread.findFirstOrThrow({ where: { botId } });
      const events = send(page.id, [
        comment("a", "Ship on Friday.", "Make it Thursday"),
        comment("b", "Review on Monday.", "Drop this", "00000000", "A line that was deleted"),
      ]);
      const next = () => runAsTenant(actor, () => events.next());

      expect((await next()).value).toEqual({ kind: "lost", ids: ["b"] });
      expect((await next()).value).toEqual({ kind: "working" });
      const asked = await system.message.findFirstOrThrow({
        where: { threadId: thread.id, role: "user" },
        select: { blocks: true, runId: true },
      });
      const text = (asked.blocks as { text: string }[])[0]!.text;
      expect(text).toContain("1. <Text>: Make it Thursday");
      expect(text).toContain("save_page");
      expect(text).not.toContain("Drop this");
      expect(text).not.toContain("Ship on Friday.");
      const run = await system.run.findUniqueOrThrow({ where: { id: asked.runId! } });
      const [spot] = (run.pageEdit as { spots: { start: number; end: number }[] }).spots;
      expect(SOURCE.slice(spot!.start, spot!.end)).toBe("<Text>Ship on Friday.</Text>");
      expect(spot).toMatchObject({ target: { label: "Ship on Friday.", occurrence: 0 } });

      const done = next();
      await saveVersion(page.id, 2);
      await system.run.update({
        where: { id: asked.runId! },
        data: { pageEdit: { ...(run.pageEdit as object), saved: 2 } },
      });
      const reply = await createThreadMessage(system, {
        threadId: thread.id,
        role: "bot",
        botId,
        blocks: [{ kind: "text", text: "Moved it to Thursday." }],
      });
      await system.message.update({ where: { id: reply.id }, data: { runId: asked.runId } });
      await system.run.update({ where: { id: asked.runId! }, data: { status: "completed" } });
      await runAsTenant(actor, () =>
        deps.events.append({
          spaceId: actor.spaceId,
          threadId: thread.id,
          botId,
          type: "thread.message.updated",
          payload: { messageId: reply.id },
        }),
      );
      expect((await done).value).toEqual({ kind: "edited", version: 2 });
    });

    it("credits only a save made by the comments' own run, not someone else's", async () => {
      const page = await savePage([], undefined, SOURCE);
      const thread = await system.thread.findFirstOrThrow({ where: { botId } });
      const events = send(page.id, [comment("a", "Ship on Friday.", "Thursday")]);
      const next = () => runAsTenant(actor, () => events.next());
      expect((await next()).value).toEqual({ kind: "working" });
      const asked = await system.message.findFirstOrThrow({
        where: { threadId: thread.id, role: "user" },
        select: { runId: true },
      });

      const done = next();
      await saveVersion(page.id, 2);
      const reply = await createThreadMessage(system, {
        threadId: thread.id,
        role: "bot",
        botId,
        blocks: [{ kind: "text", text: "It already says Friday for a reason." }],
      });
      await system.message.update({ where: { id: reply.id }, data: { runId: asked.runId } });
      await system.run.update({ where: { id: asked.runId! }, data: { status: "completed" } });
      await runAsTenant(actor, () =>
        deps.events.append({
          spaceId: actor.spaceId,
          threadId: thread.id,
          botId,
          type: "thread.message.updated",
          payload: { messageId: reply.id },
        }),
      );
      expect((await done).value).toEqual({ kind: "unchanged" });
    });

    it("sends nothing when the page moved on, or when every block is gone", async () => {
      const page = await savePage([], undefined, SOURCE);
      const first = send(page.id, [comment("a", "Ship on Friday.", "Thursday")], 7);
      expect((await runAsTenant(actor, () => first.next())).value).toEqual({
        kind: "stale",
        version: 1,
      });

      const second = send(page.id, [
        comment("a", "Ship on Friday.", "Thursday", "00000000", "A line that was deleted"),
      ]);
      const events = [];
      for (let step = await runAsTenant(actor, () => second.next()); !step.done; ) {
        events.push(step.value);
        step = await runAsTenant(actor, () => second.next());
      }
      expect(events).toEqual([{ kind: "lost", ids: ["a"] }]);
      expect(await sentToBot()).toBe(0);
    });
  });
});
