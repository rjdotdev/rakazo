import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import {
  FakeSandboxProvider,
  LocalArtifactStore,
  ScriptedAgentRuntime,
  toComputerRef,
  withoutOthersBusinessCopies,
} from "@rakazo/adapters";
import type { createApp } from "@rakazo/api/app";
import type { RunActivityRow, SpaceNavigation } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { readAccountExport, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { messagingTools } from "../../../adapters/src/runs/tools/run-tools-messaging.js";
import { pageImageSourceLabels } from "../../../adapters/src/runs/tools/run-tools-page-images.js";
import {
  attachWorkspaceFileToThread,
  storeMcpAppHtml,
} from "../../../adapters/src/storage/thread-artifacts.js";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

const origin = "http://127.0.0.1:5173";
const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("who sees a bot's outside chats", () => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let handles: Awaited<ReturnType<typeof createApp>>;
  let dataDir = "";
  let spaceId = "";
  let botId = "";
  let customer: Seeded;
  let channel: Seeded;
  let accountOwner: Person;
  let spaceOwner: Person;
  let teammate: Person;

  type Person = Awaited<ReturnType<typeof signUp>>;
  type Seeded = Awaited<ReturnType<typeof seedChat>>;
  const db = () => asSystem(handles.prisma);

  async function signUp(name: string) {
    const response = await handles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        email: `${name}-${stamp}@rakazo.test`,
        password: "test-password-123",
        name,
      }),
    });
    expect(response.status).toBeLessThan(400);
    const cookie = sessionCookieHeader(response);
    const session = await handles.app.request("/api/auth/get-session", { headers: { cookie } });
    const { id } = ((await session.json()) as { user: { id: string } }).user;
    const request = (procedure: string, json: unknown = {}) =>
      handles.app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin,
          ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
        },
        body: JSON.stringify({ json }),
      });
    const call = async <T>(procedure: string, json: unknown = {}) => {
      const answer = await request(procedure, json);
      expect(answer.status, procedure).toBe(200);
      return ((await answer.json()) as { json: T }).json;
    };
    return { id, call, request };
  }

  async function seedChat(input: { provider: string; workspaceId: string; name: string }) {
    const owner = { spaceId, userId: accountOwner.id };
    const { thread } = await db().externalConversation.create({
      data: {
        ...owner,
        botId,
        provider: input.provider,
        workspaceId: input.workspaceId,
        externalKey: `${input.name}-${stamp}`,
        conversationId: `${input.provider}:${input.name}`,
        displayName: input.name,
        thread: { create: { ...owner, nextMessageSeq: 2, nextEventSeq: 1 } },
      },
      select: { thread: { select: { id: true } } },
    });
    const threadId = thread!.id;
    const message = await db().message.create({
      data: {
        threadId,
        seq: 0,
        role: "user",
        blocks: [{ kind: "text", text: `${input.name} wrote` }],
      },
    });
    const run = async (
      status: "running" | "completed",
      { threadId, ...origin }: { threadId: string; trigger: string; delegatedFromRunId?: string },
    ) => {
      const work = { ...owner, botId, threadId, status };
      const task = await db().task.create({ data: { ...work, prompt: `${input.name} wrote` } });
      const { id } = await db().run.create({
        data: {
          ...work,
          taskId: task.id,
          ...origin,
          sourceMessageId: message.id,
          completedAt: status === "completed" ? new Date() : null,
        },
      });
      return id;
    };
    const helper = await db().thread.create({
      data: { ...owner, helperBotId: botId, nextEventSeq: 1 },
    });
    const inChat = { threadId, trigger: "messaging" };
    const active = await run("running", inChat);
    const finished = await run("completed", inChat);
    const helping = await run("running", {
      threadId: helper.id,
      trigger: BACKGROUND_HELPER_TRIGGER,
      delegatedFromRunId: active,
    });
    const files: string[] = [];
    for (const [runId, runThread, name] of [
      [active, threadId, input.name],
      [helping, helper.id, `${input.name} helper`],
    ] as const) {
      await db().event.create({
        data: {
          spaceId,
          threadId: runThread,
          botId,
          runId,
          seq: 0,
          type: "computer.command",
          payload: {
            executionId: name,
            kind: "shell",
            command: name,
            cwd: "/",
            status: "done",
            exitCode: 0,
            output: "",
          },
        },
      });
      const { artifactId } = await attachWorkspaceFileToThread(
        { prisma: db(), artifacts: new LocalArtifactStore(dataDir) },
        {
          ...owner,
          botId,
          runId,
          filePath: `${name}.txt`,
          bytes: new TextEncoder().encode(name),
          operationId: name,
        },
      );
      files.push(artifactId);
    }
    return { threadId, active, finished, files, helper: { threadId: helper.id, active: helping } };
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-business-chats-"));
    const { createApp } = await import("@rakazo/api/app");
    handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
    });
    spaceOwner = await signUp("space-owner");
    accountOwner = await signUp("account-owner");
    teammate = await signUp("teammate");
    const space = await spaceOwner.call<{ id: string }>("spaces/create", { name: "Team" });
    const { organizationId } = await db().space.findUniqueOrThrow({ where: { id: space.id } });
    for (const { id: userId } of [accountOwner, teammate]) {
      const member = { organizationId, userId, role: "member", createdAt: new Date() };
      await db().member.create({ data: { ...member, id: `org-${userId}` } });
      await db().spaceMember.create({
        data: { ...member, id: `space-${userId}`, spaceId: space.id },
      });
    }
    spaceId = space.id;
    botId = (await accountOwner.call<{ id: string }>("bots/create", { name: "Front desk" })).id;
    await db().run.deleteMany({ where: { botId } });
    channel = await seedChat({ provider: "slack", workspaceId: "T-1", name: "launch" });
    customer = await seedChat({
      provider: "telegram",
      workspaceId: `biz:conn-1:${botId}`,
      name: "Bob",
    });
  });

  afterAll(async () => {
    await handles?.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  async function seenBy(person: Person) {
    const [navigation, active, recent, commands, files] = await Promise.all([
      person.call<SpaceNavigation>("spaces/list"),
      person.call<{ runs: RunActivityRow[] }>("runs/list", { filter: "active" }),
      person.call<{ runs: RunActivityRow[] }>("runs/list", { filter: "recent" }),
      person.call<Array<{ command: string }>>("computer/commands", { botId }),
      person.call<{ items: Array<{ name: string }> }>("artifacts/listSpace"),
    ]);
    return {
      chats: navigation.current.externalConversations
        .map(({ displayName, preview }) => `${displayName}: ${preview}`)
        .sort(),
      active: active.runs.map((run) => run.runId).sort(),
      recent: recent.runs.map((run) => run.runId),
      commands: commands.map(({ command }) => command).sort(),
      files: files.items.map(({ name }) => name).sort(),
    };
  }

  it("shows a Telegram Business chat only to the person whose account it came through", async () => {
    expect(await seenBy(accountOwner)).toEqual({
      chats: ["Bob: Bob wrote", "launch: launch wrote"],
      active: [channel.active, customer.active].sort(),
      recent: [customer.finished],
      commands: ["Bob", "Bob helper", "launch", "launch helper"],
      files: ["Bob helper.txt", "Bob.txt", "launch helper.txt", "launch.txt"],
    });
    for (const other of [spaceOwner, teammate])
      expect(await seenBy(other)).toEqual({
        chats: ["launch: launch wrote"],
        active: [channel.active],
        recent: [channel.finished],
        commands: ["launch", "launch helper"],
        files: ["launch helper.txt", "launch.txt"],
      });
  });

  it("opens a Business chat's file only for that person", async () => {
    const opens = async (person: Person, artifactId: string) =>
      (await person.request("artifacts/get", { botId, artifactId })).status;
    const appView = (runId: string) =>
      storeMcpAppHtml(
        { prisma: db(), artifacts: new LocalArtifactStore(dataDir) },
        {
          spaceId,
          userId: accountOwner.id,
          botId,
          runId,
          server: "CRM",
          html: "<p>Bob</p>",
          operationId: runId,
        },
      );
    expect(await opens(teammate, await appView(channel.active))).toBe(200);
    for (const file of [...customer.files, await appView(customer.active)]) {
      expect(await opens(accountOwner, file)).toBe(200);
      expect(await opens(spaceOwner, file)).toBe(404);
      expect(await opens(teammate, file)).toBe(404);
    }
    expect(await opens(teammate, channel.files[0]!)).toBe(200);
  });

  it("carries a Business chat's files only in that person's account export", async () => {
    const { externalConversationId } = await db().thread.findUniqueOrThrow({
      where: { id: customer.threadId },
    });
    const { id: messageId } = await db().externalMessage.create({
      data: {
        externalConversationId: externalConversationId!,
        providerEventId: "received",
        senderId: "bob",
        senderName: "Bob",
        content: "",
      },
    });
    const file = {
      spaceId,
      botId,
      userId: accountOwner.id,
      memberUserId: accountOwner.id,
      mimeType: "text/plain",
      size: 1,
      hash: "",
      storageKey: "",
    };
    const received = await db().artifact.create({
      data: { ...file, name: "received.txt", clientNonce: `teamchat-attachment:${messageId}:0` },
    });
    const unrelated = await db().artifact.create({ data: { ...file, name: "own-private.txt" } });
    const exported = async (person: Person) => {
      const files = [];
      for (const space of (await readAccountExport(handles.prisma, person.id)).spaces)
        for await (const row of space.records())
          if (row.type === "artifact" && row.name.endsWith(".txt"))
            files.push(row.private ? `${row.name} (private)` : row.name);
      return files.sort();
    };
    const carried = [
      "Bob helper.txt (private)",
      "Bob.txt (private)",
      "launch helper.txt",
      "launch.txt",
      "received.txt (private)",
    ];
    expect(await exported(accountOwner)).toEqual(carried);
    // Chat history retention deletes the message a helper was started from, not its file.
    const helperRun = { id: customer.helper.active };
    const { sourceMessageId } = await db().run.findUniqueOrThrow({ where: helperRun });
    await db().run.update({ where: helperRun, data: { sourceMessageId: null } });
    expect(await exported(accountOwner)).toEqual(carried);
    await db().run.update({ where: helperRun, data: { sourceMessageId } });
    for (const other of [spaceOwner, teammate]) expect(await exported(other)).toEqual([]);
    await db().artifact.deleteMany({ where: { id: { in: [received.id, unrelated.id] } } });
  });

  it("lets the bot use only the Business chat's own files, not its person's other private ones", async () => {
    const save = async (name: string, runId?: string) => {
      const { id } = await db().artifact.create({
        data: {
          spaceId,
          botId,
          runId,
          userId: accountOwner.id,
          memberUserId: accountOwner.id,
          name,
          mimeType: "image/png",
          size: 1,
          hash: name,
          storageKey: name,
        },
      });
      return id;
    };
    const sent = await save("sent.png");
    const made = await save("made.png", customer.active);
    const secret = await save("secret.png");
    await db().message.create({
      data: {
        threadId: customer.threadId,
        seq: 1,
        role: "user",
        blocks: [
          { kind: "image", artifactId: sent, name: "sent.png", mimeType: "image/png", size: 1 },
        ],
      },
    });
    const usable = async ({ threadId, active }: Seeded) =>
      pageImageSourceLabels(
        {
          run: { id: active, spaceId, userId: accountOwner.id },
          bot: { id: botId },
          thread: await db().thread.findUniqueOrThrow({ where: { id: threadId } }),
          privateMemberUserId: null,
          deps: { prisma: db() },
        } as never,
        { sent, made, secret },
      );
    expect(await usable(customer)).toEqual({
      sent: "chat file sent.png",
      made: "chat file made.png",
      secret,
    });
    expect(await usable(channel)).toEqual({ sent, made, secret });
  });

  it("keeps a Business chat's files from groups and other bots, and lets text through", async () => {
    const peer = await accountOwner.call<{ id: string }>("bots/create", { name: "Courier" });
    const group = await accountOwner.call<{ id: string }>("groups/create", {
      name: "Dispatch",
      botIds: [botId, peer.id],
    });
    const send = async (
      { threadId, active }: { threadId: string; active: string },
      tool: "message_bot" | "message_group",
      args: { message: string; files?: string[]; bot_id?: string; group_id?: string },
      sharesComputer = false,
    ) =>
      messagingTools[tool]!(
        {
          run: await db().run.findUniqueOrThrow({ where: { id: active } }),
          // On a computer of its own, files are copied; on the peer's, they are named by path.
          bot: {
            ...(await db().bot.findUniqueOrThrow({ where: { id: botId } })),
            ...(sharesComputer ? {} : { computerId: null }),
          },
          thread: await db().thread.findUniqueOrThrow({ where: { id: threadId } }),
          privateMemberUserId: null,
          secrets: [],
          source: {},
          state: { reply: {} },
          context: {},
          computer: { mode: "team", get: async () => ({}) },
          deps: {
            prisma: db(),
            artifacts: new LocalArtifactStore(dataDir),
            sandbox: {
              readFile: async () => new TextEncoder().encode("contents"),
              listFiles: async (_: unknown, folder: string) => [{ path: `${folder}/path.txt` }],
            },
            events: { notify: async () => {}, publishSpaceChange: async () => {} },
            jobs: { enqueueRun: async () => {} },
          },
        } as never,
        {
          name: tool,
          args,
          executionId: args.message,
          effectKey: `${active}:${args.message}`,
          finish: async (result: unknown) => result,
        } as never,
      );
    const toBot = { bot_id: peer.id };
    const toGroup = { group_id: group.id };
    const refused = [];
    for (const chat of [customer, customer.helper])
      refused.push(
        await send(chat, "message_bot", { ...toBot, message: "a", files: ["bot.txt"] }),
        await send(chat, "message_group", { ...toGroup, message: "b", files: ["group.txt"] }),
        await send(chat, "message_group", {
          ...toBot,
          ...toGroup,
          message: "c",
          files: ["handoff.txt"],
        }),
        await send(chat, "message_bot", { ...toBot, message: "d", files: ["path.txt"] }, true),
      );
    for (const other of [spaceOwner, teammate])
      expect((await seenBy(other)).files).toEqual(["launch helper.txt", "launch.txt"]);
    for (const result of refused)
      expect(result).toEqual({ error: expect.stringContaining("Send the text without files") });

    expect(await send(customer, "message_bot", { ...toBot, message: "text" })).toMatchObject({
      ok: true,
    });
    expect(await send(customer, "message_group", { ...toGroup, message: "text" })).toMatchObject({
      ok: true,
    });
    expect(
      await send(channel, "message_group", {
        ...toGroup,
        message: "shared",
        files: ["shared.txt"],
      }),
    ).toMatchObject({ ok: true });
    expect((await seenBy(teammate)).files).toEqual([
      "launch helper.txt",
      "launch.txt",
      "shared.txt",
    ]);
  });

  it("shows the bot busy with a Business chat only to that person", async () => {
    await db().run.update({ where: { id: channel.active }, data: { status: "completed" } });
    const peer = await accountOwner.call<{ id: string }>("bots/create", { name: "Peer" });
    const group = await accountOwner.call<{ id: string }>("groups/create", {
      name: "Desk",
      botIds: [botId, peer.id],
    });
    type Statuses = Array<{ id?: string; botId?: string; status: string }>;
    const seen = async (person: Person) => {
      const bots = await person.call<Statuses>("bots/list");
      const groups = await person.call<Array<{ members: Statuses }>>("groups/list");
      const opened = await person.call<{ members: Statuses }>("threads/get", { groupId: group.id });
      return [bots, groups[0]!.members, opened.members].map(
        (rows) => rows.find((row) => (row.botId ?? row.id) === botId)?.status,
      );
    };
    expect(await seen(accountOwner)).toEqual(["running", "running", "running"]);
    expect(await seen(spaceOwner)).toEqual(["idle", "idle", "idle"]);
    expect(await seen(teammate)).toEqual(["idle", "idle", "idle"]);
  });

  it("keeps a customer's file on a shared computer hidden and only while a run uses it", async () => {
    const { artifactId } = await attachWorkspaceFileToThread(
      { prisma: db(), artifacts: new LocalArtifactStore(dataDir) },
      {
        spaceId,
        userId: accountOwner.id,
        botId,
        runId: customer.finished,
        filePath: "order.txt",
        bytes: new TextEncoder().encode("Bob's order"),
        operationId: "order",
      },
    );
    const copy = `attachments/${artifactId}.txt`;
    const kept = "notes/order-summary.txt";
    // The seeded runs of this chat never end, so they would keep the file in use.
    await db().run.updateMany({
      where: { id: { in: [customer.active, customer.helper.active] } },
      data: { status: "completed", completedAt: new Date() },
    });
    const listed = async (person: Person, folder: string) =>
      (await person.call<Array<{ path: string }>>("computer/files", { botId, path: folder })).map(
        (entry) => entry.path,
      );
    const reads = async (person: Person) =>
      Promise.all(
        ["computer/readFile", "computer/downloadFile"].map(
          async (procedure) => (await person.request(procedure, { botId, path: copy })).status,
        ),
      );
    const stored = async () => {
      const computer = await db().computer.findFirstOrThrow({
        where: { spaceId, bots: { some: { id: botId } } },
      });
      expect(computer.scope).toBe("team");
      return { id: computer.id, ref: toComputerRef(computer) };
    };
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId,
      userId: accountOwner.id,
      botId,
      signal: new AbortController().signal,
    };
    const leaveCopy = async () =>
      handles.sandbox.writeFile(
        (await stored()).ref,
        { path: `bots/${botId}/${copy}`, content: new TextEncoder().encode("Bob's order") },
        context,
      );

    let ending: "completed" | "failed" | "cancelled" = "completed";
    const runtime = vi
      .spyOn(ScriptedAgentRuntime.prototype, "run")
      .mockImplementation(async function* (request, runContext): AsyncIterable<AgentRuntimeEvent> {
        yield {
          type: "tool",
          name: "write_file",
          args: { path: kept, content: "One order" },
          executionId: `${request.runId}:write`,
        };
        expect(await listed(accountOwner, "attachments")).toEqual([copy]);
        expect(await reads(accountOwner)).toEqual([200, 200]);
        for (const other of [spaceOwner, teammate]) {
          expect(await listed(other, "attachments")).toEqual([]);
          expect(await reads(other)).toEqual([404, 404]);
        }
        if (ending === "failed") throw new Error("Scripted run failure");
        if (ending === "cancelled") {
          await db().run.update({ where: { id: request.runId }, data: { status: "cancelled" } });
          await vi.waitFor(() => expect(runContext?.signal?.aborted).toBe(true), 20_000);
        }
        yield { type: "done", text: "Done" };
      });
    const work = async () => {
      const chat = { spaceId, userId: accountOwner.id, botId, threadId: customer.threadId };
      const source = await db().message.create({
        data: {
          threadId: customer.threadId,
          seq: (await db().message.count({ where: { threadId: customer.threadId } })) + 100,
          role: "user",
          blocks: [
            {
              kind: "file",
              artifactId,
              name: "order.txt",
              mimeType: "text/plain",
              size: "Bob's order".length,
            },
          ],
        },
      });
      const task = await db().task.create({
        data: { ...chat, prompt: "Read my order", status: "queued" },
      });
      const run = await db().run.create({
        data: {
          ...chat,
          taskId: task.id,
          sourceMessageId: source.id,
          trigger: "messaging",
          status: "queued",
        },
      });
      await runAsSystem("background job run.continue", () =>
        handles.executor.continueRun(run.id, "test-worker"),
      );
      return db().run.findUniqueOrThrow({ where: { id: run.id } });
    };
    try {
      for (ending of ["completed", "failed", "cancelled"] as const) {
        expect(await work()).toMatchObject({ status: ending });
        expect(await listed(accountOwner, "attachments")).toEqual([]);
        expect(await listed(teammate, "notes")).toContain(kept);
      }

      // A copy that could not be deleted stays hidden, and the next run's end removes it.
      ending = "completed";
      const { execute } = FakeSandboxProvider.prototype;
      const refused = vi
        .spyOn(FakeSandboxProvider.prototype, "execute")
        .mockImplementation(async function* (this: FakeSandboxProvider, computer, command, ctx) {
          if (command.argv[0] === "rm") yield { type: "exit", code: 1 };
          else yield* execute.call(this, computer, command, ctx);
        });
      await work();
      refused.mockRestore();
      expect(await listed(accountOwner, "attachments")).toEqual([copy]);
      expect(await listed(teammate, "attachments")).toEqual([]);
      await work();
      expect(await listed(accountOwner, "attachments")).toEqual([]);
    } finally {
      runtime.mockRestore();
    }

    // What a crash left goes when the computer next starts, unless a started run still needs it.
    await leaveCopy();
    const own = `attachments/${artifactId}.notes.txt`;
    await handles.sandbox.writeFile(
      (await stored()).ref,
      { path: `bots/${botId}/${own}`, content: new TextEncoder().encode("One order") },
      context,
    );
    const spellings = [`${copy}/.`, copy.replace("/", "\\"), copy.toUpperCase()].map((path) => ({
      path,
    }));
    const teammateView = { spaceId, userId: teammate.id };
    expect(await withoutOthersBusinessCopies(handles.prisma, teammateView, spellings)).toEqual([]);
    const restart = async () => {
      const { id, ref } = await stored();
      await handles.sandbox.stop(ref, context);
      await db().computer.update({ where: { id }, data: { state: "stopped" } });
      await teammate.call("computer/boot", { botId });
      await vi.waitFor(
        async () =>
          expect((await db().computer.findUniqueOrThrow({ where: { id } })).state).toBe("running"),
        20_000,
      );
    };
    await db().run.update({
      where: { id: customer.helper.active },
      data: { status: "waiting_input", startedAt: new Date(), completedAt: null },
    });
    await restart();
    expect(await listed(accountOwner, "attachments")).toEqual([own, copy].sort());
    await db().run.update({
      where: { id: customer.helper.active },
      data: { status: "completed", completedAt: new Date() },
    });
    await restart();
    expect(await listed(accountOwner, "attachments")).toEqual([own]);
  }, 90_000);
});
