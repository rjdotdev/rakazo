import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ComposioConnector, FakeComposioClient, PiAgentRuntime, TeamChat } from "@rakazo/adapters";
import type { EmailContext, MessageBlock, OutgoingDraft, ThreadMessage } from "@rakazo/contracts";
import { cardDraft, outgoingDraftExtras, outgoingDraftSubmission } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import {
  answerRunInput,
  pruneChatHistory,
  readHistory,
  runAsSystem,
  runAsTenant,
  searchHistory,
  sendUserMessage,
} from "@rakazo/db";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorRequest, ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const SEND = "GMAIL_SEND_EMAIL";
const BATCH = "COMPOSIO_MULTI_EXECUTE_TOOL";
const FILES = ["reports/notes.txt", "reports/q4.pdf"];
const bytes = (text: string) => new TextEncoder().encode(text);
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

const sendSchema = {
  type: "object",
  properties: {
    attachment: { type: "array", items: { type: "object", file_uploadable: true } },
    file: { type: "object", file_uploadable: true },
    include_signature: { type: "boolean", default: true },
  },
};

/** A mailbox reached the way a real session reaches it, through the batch tool. */
class MailClient extends FakeComposioClient {
  readonly uploads: string[] = [];
  lookingUp: (() => Promise<void>) | undefined;
  readonly tools = {
    getRawComposioToolBySlug: async () => {
      await this.lookingUp?.();
      return { toolkit: { slug: "gmail" }, inputParameters: sendSchema };
    },
  } as unknown as NonNullable<ComposioConnector["client"]>["tools"];
  /** What the mailbox answers a card's own reads, and which were made. */
  readonly mailbox: Record<string, () => Promise<unknown>> = {
    GMAIL_LIST_SEND_AS: async () => ({
      sendAs: [{ isPrimary: true, sendAsEmail: "me@example.test", signature: "<b>Kim</b>" }],
    }),
    GMAIL_FETCH_MESSAGE_BY_THREAD_ID: async () => ({
      messages: [
        {
          ...{ messageTimestamp: "2026-12-24T10:00:00Z", subject: "Q4 numbers" },
          ...{ sender: "sam@example.test", messageText: "Can you send the report?" },
        },
      ],
    }),
  };
  readonly reads: string[] = [];
  /** Holds an upload open, like a worker that dies while it sends. */
  uploading: ((file: File) => Promise<void>) | undefined;
  readonly files = {
    upload: async ({ file }: { file: File }) => {
      await this.uploading?.(file);
      this.uploads.push(await file.text());
      return { name: file.name, mimetype: file.type, s3key: `uploads/${this.uploads.length}` };
    },
  } as never;

  override async create(...input: Parameters<FakeComposioClient["create"]>) {
    const session = await super.create(...input);
    const listed = session.tools;
    const { execute } = session;
    session.execute = async (tool, args, ...rest) => {
      if (!(tool in this.mailbox)) return execute(tool, args, ...rest);
      this.reads.push(tool);
      const data = (await this.mailbox[tool]!()) as Record<string, unknown>;
      return { data, error: null, logId: "", resultType: "completed" };
    };
    session.tools = async () => [
      ...(await listed()),
      {
        type: "function",
        function: {
          name: BATCH,
          description: "Run app actions",
          parameters: {
            type: "object",
            properties: { tools: { type: "array", items: { type: "object" } } },
          },
        },
      },
    ];
    return session;
  }

  get sent() {
    return this.executions.flatMap(({ args }) =>
      (args.tools as Array<{ arguments: unknown }>).map((item) => item.arguments),
    );
  }
}

const lastResult = (request: ModelEmulatorRequest) =>
  String(request.messages.findLast((message) => message.role === "tool")?.content);
const ends = (result: RegExp): ModelEmulatorStep => ({
  expect: (request) => expect(lastResult(request)).toMatch(result),
  response: { type: "text", text: "Done." },
});
const sendsEmail: ModelEmulatorStep = {
  expect() {},
  response: {
    type: "tool",
    id: "send",
    name: BATCH,
    arguments: {
      tools: [
        {
          tool_slug: SEND,
          arguments: {
            recipient_email: "sam@example.test",
            subject: "Q4 report",
            body: "Attached.",
            bcc: ["archive@example.test"],
            attachment: FILES,
          },
        },
      ],
    },
  },
};
const refused = /so nothing was sent/;
const missing = /was not found on your computer or could not be read/;

/** The bot hands the whole job to a background helper, which works through `steps`. */
function byHelper(steps: ModelEmulatorStep[]): ModelEmulatorStep[] {
  let delegated = false;
  const isBot = (request: ModelEmulatorRequest) =>
    request.tools?.some((tool) => tool.function.name === "run_subagent");
  const step: ModelEmulatorStep = {
    expect: (request) => (isBot(request) ? undefined : steps[0]!.expect(request)),
    response(request) {
      if (!isBot(request)) {
        const { response } = steps.shift()!;
        return typeof response === "function" ? response(request) : response;
      }
      if (delegated) return { type: "text", text: "Started." };
      delegated = true;
      return {
        type: "tool",
        id: "delegate",
        name: "run_subagent",
        arguments: { name: "helper", task: "Email Sam the Q4 report." },
      };
    },
  };
  return Array.from({ length: steps.length + 4 }, () => step);
}

/** The owner asks for the email from a team chat channel their bot is in. */
async function askInTeamChat(
  { prisma, jobs }: Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>,
  { userId, spaceId }: { userId: string; spaceId: string },
  botId: string,
) {
  const db = asSystem(prisma);
  const workspaceId = `workspace-${randomUUID()}`;
  const owner = { userId, spaceId, botId, provider: "slack", workspaceId };
  await db.messagingInstallation.create({
    data: { ...owner, workspaceName: "Team", ciphertext: "sealed", ownerAddress: "U-OWNER" },
  });
  const conversation = await db.externalConversation.create({
    data: { ...owner, externalKey: "channel:C-1", conversationId: "slack:C-1" },
  });
  await db.thread.create({ data: { userId, spaceId, externalConversationId: conversation.id } });
  const message = await db.externalMessage.create({
    data: {
      externalConversationId: conversation.id,
      providerEventId: randomUUID(),
      kind: "mention",
      senderId: "U-OWNER",
      senderName: "Owner",
      content: "Email Sam the Q4 report.",
      status: "received",
    },
  });
  const events = { sendUserMessage: sendUserMessage.bind(undefined, db) };
  await runAsSystem("team chat fixture", () =>
    new TeamChat({ prisma: db, events, jobs }).startAgentRun(message.id, ["received"]),
  );
  return conversation.id;
}

describe.skipIf(!databaseAvailable)("an email draft whose file changed", () => {
  const cleanups: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function draftedEmail(
    steps: ModelEmulatorStep[],
    inTeamChat = false,
    content: string | null = "first version",
    {
      rule = SEND,
      notifyOnFinish = false,
      prepare,
    }: { rule?: string; notifyOnFinish?: boolean; prepare?: (mail: MailClient) => void } = {},
  ) {
    const model = await startModelEmulator({
      apiKey: "offline-draft-key",
      steps,
    });
    cleanups.push(() => model.close());
    const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-draft-files-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    const mail = new MailClient();
    prepare?.(mail);
    const notices: unknown[] = [];
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      realtimeDatabaseUrl: process.env.DATABASE_URL!,
      authUrl: origin,
      webOrigin: origin,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "pi",
      runtime: new PiAgentRuntime(),
      wakeupDriver: "memory",
      signupsEnabled: "true",
      composio: new ComposioConnector({ client: mail }),
      notifications: {
        describe: () => ({ id: "recorded", capabilities: { push: true, email: false } }) as never,
        send: async (notice) => void notices.push(notice),
      },
      encryptionKey: "offline-draft-files-encryption-key",
    });
    cleanups.push(() => handles.stop());
    const db = asSystem(handles.prisma);
    const disk = { content: content ?? undefined };
    const readFile = vi.spyOn(handles.sandbox, "readFile").mockImplementation(async (_box, at) => {
      if (at.endsWith("notes.txt")) return bytes("notes");
      if (!at.endsWith("q4.pdf") || disk.content === undefined) throw new Error("not found");
      return bytes(disk.content);
    });
    const signUp = async (name: string) => {
      const signup = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: `draft-files-${randomUUID()}@rakazo.test`,
          password: "password12",
          name,
        }),
      });
      const cookie = sessionCookieHeader(signup);
      const post = (path: string, input: unknown, headers: Record<string, string> = {}) =>
        Promise.resolve(
          handles.app.request(path, {
            method: "POST",
            headers: { "content-type": "application/json", cookie, origin, ...headers },
            body: JSON.stringify(input),
          }),
        );
      const rpc = async <T>(procedure: string, input: unknown = {}, inSpace?: string) => {
        const response = await post(
          `/rpc/${procedure}`,
          { json: input },
          inSpace ? { "x-rakazo-space-id": inSpace } : {},
        );
        const body = (await response.json()) as { json?: T; error?: { message?: string } };
        if (response.status >= 400 || body.error)
          throw new Error(`${procedure}: ${body.error?.message ?? response.status}`);
        return body.json as T;
      };
      const get = (path: string) =>
        Promise.resolve(handles.app.request(path, { headers: { cookie, origin } }));
      return { cookie, get, post, rpc };
    };
    const owner = await signUp("Draft files fixture");
    const { cookie, rpc } = owner;
    await rpc("models/connect", {
      provider: model.model.provider,
      modelId: model.model.id,
      baseUrl: model.baseUrl,
      apiKey: "offline-draft-key",
      contextWindow: 160_000,
      maxTokens: 4096,
    });
    const actor = await rpc<{ userId: string; spaceId: string }>("me");
    await db.connection.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        connectorId: "composio",
        provider: "GMAIL",
        displayName: "Gmail",
        status: "connected",
        providerRef: mail.connect(actor.userId, "GMAIL"),
      },
    });
    const bot = await rpc<{ id: string }>("bots/create", {
      name: "Mail fixture",
      title: "",
      description: "",
      instructions: "Send the email.",
      notifyOnFinish,
    });
    await discardBotIntroRun(handles, cookie, bot.id);
    await rpc("bots/update", {
      botId: bot.id,
      modelProvider: model.model.provider,
      modelId: model.model.id,
    });
    await db.userActionApprovalRule.create({
      data: {
        userId: actor.userId,
        effect: "require_approval",
        matchKind: "tool",
        matchValue: rule,
      },
    });
    const brief = await rpc<{ id: string }>("artifacts/create", {
      botId: bot.id,
      name: "brief.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("brief").toString("base64"),
    });
    const conversationId = inTeamChat ? await askInTeamChat(handles, actor, bot.id) : "";
    if (!inTeamChat)
      await rpc("threads/send", {
        botId: bot.id,
        text: "Email Sam the Q4 report.",
        artifactIds: [brief.id],
      });
    const waiting = () =>
      db.run.findFirst({ where: { spaceId: actor.spaceId, status: "waiting_input" } });
    await expect.poll(waiting, { timeout: 15_000, interval: 50 }).not.toBeNull();
    const { id: runId } = (await waiting())!;
    const runIs = (status: string) =>
      expect
        .poll(
          async () => {
            const run = await db.run.findUniqueOrThrow({ where: { id: runId } });
            if (run.status === "failed") model.assertComplete();
            return run.status;
          },
          { timeout: 15_000, interval: 50 },
        )
        .toBe(status);
    const cards = async () => {
      const messages = await db.message.findMany({
        where: { runId, role: "bot" },
        orderBy: { seq: "asc" },
      });
      return messages.flatMap(({ id, threadId, blocks }) =>
        (blocks as MessageBlock[]).flatMap((block) =>
          block.kind === "ask" ? [{ id, threadId, block, draft: cardDraft(block).draft! }] : [],
        ),
      );
    };
    const effects = async () =>
      (
        await db.externalEffect.findMany({
          where: { runId, kind: { notIn: ["runtime_checkpoint", "email_context"] } },
          orderBy: { createdAt: "asc" },
        })
      ).map(({ status }) => status);
    const answer = (messageId: string, value: string) =>
      rpc("threads/answer", { botId: bot.id, runId, messageId, answer: value });
    const [card] = await cards();
    /** What the owner's app reads for a card. */
    const emailContext = ({ block }: { block: { emailContext?: { id?: string } } }) =>
      rpc<EmailContext | null>("threads/emailContext", { id: block.emailContext?.id });
    return {
      actor,
      answer,
      bot,
      card: card!,
      cards,
      conversationId,
      db,
      disk,
      effects,
      emailContext,
      handles,
      mail,
      model,
      notices,
      owner,
      readFile,
      rpc,
      runId,
      runIs,
      signUp,
    };
  }

  const body = "Edited.";
  const editedAnswer = (draft: OutgoingDraft, signature = false) =>
    outgoingDraftSubmission(
      draft,
      { kind: "email", to: "taylor@example.test", subject: "Q4 report", body },
      { cc: "", bcc: "books@example.test, legal@example.test", signature },
    )!;
  const unedited = (draft: OutgoingDraft) =>
    outgoingDraftSubmission(draft, draft.values, outgoingDraftExtras(draft))!;

  async function newCard(mail: Awaited<ReturnType<typeof draftedEmail>>, count = 2) {
    await expect.poll(async () => (await mail.cards()).length, { timeout: 15_000 }).toBe(count);
    await mail.runIs("waiting_input");
    expect(mail.mail.sent).toEqual([]);
    expect(mail.mail.uploads).toEqual([]);
    return (await mail.cards())[count - 1]!;
  }

  it("shows the edits and the new file on a new card each time, then sends once", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)]);
    const { answer, card, cards, disk, effects, runIs } = mail;
    expect(card.draft).toMatchObject({
      bcc: ["archive@example.test"],
      files: [
        { name: "notes.txt", size: 5, hash: hashOf("notes") },
        { name: "q4.pdf", size: 13, hash: hashOf("first version") },
      ],
      signature: true,
    });
    // An app that hides the Bcc and the file cannot name them, so nothing is sent.
    await expect(
      answer(card.id, JSON.stringify({ outgoingDraft: card.draft.values })),
    ).rejects.toThrow();
    // Only the run's owner answers it.
    await expect(
      runAsTenant(mail.actor, () =>
        answerRunInput(mail.handles.prisma, {
          spaceId: mail.actor.spaceId,
          threadId: card.threadId,
          runId: mail.runId,
          messageId: card.id,
          answeredByUserId: randomUUID(),
          answer: editedAnswer(card.draft),
        }),
      ),
    ).resolves.toBe(false);

    disk.content = "second version";
    const sendTwice = async (id: string, value: string) => {
      const both = await Promise.allSettled([answer(id, value), answer(id, value)]);
      expect(both.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    };
    await sendTwice(card.id, editedAnswer(card.draft));
    const second = await newCard(mail);
    expect(second.block).toMatchObject({
      status: "pending",
      approvalEffectId: card.block.approvalEffectId,
      detail: expect.stringContaining("The file changed after you approved this"),
    });
    expect(second.draft).toMatchObject({
      values: { to: "taylor@example.test", subject: "Q4 report", body },
      bcc: ["books@example.test", "legal@example.test"],
      files: [{ hash: hashOf("notes") }, { hash: hashOf("second version") }],
    });
    expect(second.draft.signature).toBeUndefined();
    await expect(effects()).resolves.toEqual(["intended"]);
    const [old] = await cards();
    expect(old).toMatchObject({
      block: { status: "answered", expired: true },
      draft: { values: { body }, bcc: ["books@example.test", "legal@example.test"] },
    });
    await expect(
      mail.db.event.findMany({
        where: { threadId: card.threadId, type: "thread.message.updated" },
        orderBy: { seq: "desc" },
        take: 1,
      }),
    ).resolves.toMatchObject([
      { payload: { messageId: card.id, blocks: [{ status: "answered", expired: true }] } },
    ]);
    // The old card is done, and the new one does not take the old card's file.
    await expect(answer(card.id, editedAnswer(card.draft))).rejects.toThrow();
    await expect(answer(second.id, editedAnswer(card.draft))).rejects.toThrow();

    disk.content = "third version";
    await answer(second.id, unedited(second.draft));
    const third = await newCard(mail, 3);
    expect(third.draft).toMatchObject({
      values: second.draft.values,
      files: [{ hash: hashOf("notes") }, { hash: hashOf("third version") }],
    });
    await sendTwice(third.id, unedited(third.draft));
    await runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.uploads).toEqual(["notes", "third version"]);
    expect(mail.mail.sent).toEqual([
      {
        recipient_email: "taylor@example.test",
        subject: "Q4 report",
        body,
        bcc: ["books@example.test", "legal@example.test"],
        include_signature: false,
        attachment: [
          { name: "notes.txt", mimetype: "text/plain", s3key: "uploads/1" },
          { name: "q4.pdf", mimetype: "application/pdf", s3key: "uploads/2" },
        ],
      },
    ]);
    await expect(effects()).resolves.toEqual(["completed"]);
    expect((await cards()).map(({ block }) => block.expired)).toEqual([true, true, undefined]);
  }, 60_000);

  it("still sends the edited email once when looking up the mail tool fails after Send", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)]);
    let failures = 0;
    mail.mail.lookingUp = async () => {
      if (!(await mail.effects()).includes("approved")) return;
      failures += 1;
      throw new Error("503 service unavailable");
    };
    await mail.answer(mail.card.id, editedAnswer(mail.card.draft, true));
    await mail.runIs("completed");
    mail.model.assertComplete();
    // The signature comes from the card that was shown, so nothing is looked up after Send.
    expect(failures).toBe(0);
    expect(await mail.cards()).toHaveLength(1);
    expect(mail.mail.sent).toMatchObject([
      { body, recipient_email: "taylor@example.test", include_signature: true },
    ]);
    await expect(mail.effects()).resolves.toEqual(["completed"]);
  }, 60_000);

  it("closes an email whose files cannot be checked after Send, so only the next one is sent", async () => {
    const other = { recipient_email: "kim@example.test", subject: "Hello", body: "Hi" };
    const mail = await draftedEmail([
      sendsEmail,
      {
        ...callsOnce({ tool_slug: SEND, arguments: other }),
        expect: (request) =>
          expect(lastResult(request)).toMatch(/could not be checked, so nothing/),
      },
      ends(/logId/),
    ]);
    const { sandbox } = mail.handles;
    const writeFile = sandbox.writeFile.bind(sandbox);
    let failing = true;
    vi.spyOn(sandbox, "writeFile").mockImplementation(async (...input) => {
      if (!failing || !(await mail.effects()).includes("approved")) return writeFile(...input);
      failing = false;
      throw new Error("503 service unavailable");
    });
    await mail.answer(mail.card.id, editedAnswer(mail.card.draft));
    const next = await newCard(mail);
    expect(failing).toBe(false);
    await expect(mail.effects()).resolves.toEqual(["completed", "intended"]);
    expect((await mail.cards())[0]!.block).toMatchObject({ answer: "allow", expired: true });
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toMatchObject([other]);
  }, 60_000);

  it.each([
    { end: "discarded", by: "the bot", changes: 1 },
    { end: "expired", by: "the bot", changes: 1 },
    { end: "expired", by: "the bot", changes: 2 },
    { end: "expired", by: "a background helper", changes: 1 },
  ])(
    "never asks again once the new card is $end, drafted by $by after $changes changes",
    async ({ end, by, changes }) => {
      const steps = [sendsEmail, ends(end === "expired" ? /Nobody answered/ : /denied/)];
      const mail = await draftedEmail(by === "the bot" ? steps : byHelper(steps));
      let next = mail.card;
      for (let change = 1; change <= changes; change += 1) {
        mail.disk.content = `changed ${change} times`;
        await mail.answer(
          next.id,
          change === 1 ? editedAnswer(next.draft, true) : unedited(next.draft),
        );
        next = await newCard(mail, change + 1);
        expect(next.draft.signature).toBe(true);
      }
      if (end === "discarded") await mail.answer(next.id, "deny");
      else
        await runAsSystem("expiry fixture", async () => {
          await answerRunInput(mail.handles.prisma, {
            spaceId: mail.actor.spaceId,
            threadId: next.threadId,
            runId: mail.runId,
            messageId: next.id,
            answeredByUserId: mail.actor.userId,
            answer: "deny",
            expired: true,
          });
          await mail.handles.executor.continueRun(mail.runId, "expiry-worker");
        });
      await mail.runIs("completed");
      if (by === "the bot") mail.model.assertComplete();
      else expect(steps).toEqual([]);
      expect(mail.mail.sent).toEqual([]);
      expect(await mail.cards()).toHaveLength(changes + 1);
      await expect(mail.effects()).resolves.toEqual(["denied"]);
    },
    60_000,
  );

  /** The full approval card, which emails the draft card cannot show keep. */
  const callsOnce = (...tools: Array<{ tool_slug: string; arguments: object }>) =>
    ({
      expect() {},
      response: { type: "tool", id: "send", name: BATCH, arguments: { tools } },
    }) satisfies ModelEmulatorStep;
  const to = { recipient_email: "sam@example.test" };
  const full = { ...to, subject: "Q4 report", body: "Attached.", attachment: FILES };
  const inHtml = { tool_slug: SEND, arguments: { ...full, is_html: true } };

  it.each([
    { email: "in HTML", tools: [inHtml] },
    {
      email: "sent beside another",
      tools: [
        { tool_slug: SEND, arguments: { ...to, subject: "Hello", body: "Hi" } },
        { tool_slug: SEND, arguments: full },
      ],
    },
    {
      email: "sent after another app's file",
      tools: [
        { tool_slug: "GOOGLEDRIVE_UPLOAD_FILE", arguments: { file: "reports/notes.txt" } },
        { tool_slug: SEND, arguments: { ...full, attachment: ["reports/q4.pdf"] } },
      ],
    },
    {
      email: "that is a formatted reply",
      tools: [
        {
          tool_slug: "GMAIL_REPLY_TO_THREAD",
          arguments: {
            ...to,
            is_html: true,
            thread_id: "19bf77729bcb3a44",
            message_body: "Hi",
            attachment: FILES,
          },
        },
      ],
    },
  ])(
    "asks again about a changed file of an email $email",
    async ({ tools }) => {
      const mail = await draftedEmail([callsOnce(...tools), ends(/logId/)]);
      expect(mail.card.draft).toBeUndefined();
      mail.disk.content = "second version";
      await mail.answer(mail.card.id, "allow");
      const next = await newCard(mail);
      expect(next.draft).toBeUndefined();
      expect(next.block.detail).toContain("The file changed after you approved this");
      expect(next.block.detail).not.toContain("19bf77729bcb3a44");
      expect((await mail.cards())[0]!.block).toMatchObject({ status: "answered", expired: true });
      await mail.answer(next.id, "allow");
      await mail.runIs("completed");
      mail.model.assertComplete();
      expect(mail.mail.uploads).toEqual(["notes", "second version"]);
      expect(mail.mail.sent).toHaveLength(tools.length);
      await expect(mail.effects()).resolves.toEqual(["completed"]);
    },
    60_000,
  );

  it.each([
    { returns: "stays away", content: undefined },
    { returns: "comes back", content: "first version" },
  ])(
    "sends no file its card could not read when the file $returns",
    async ({ content }) => {
      const result = content ? /logId/ : missing;
      const mail = await draftedEmail([callsOnce(inHtml), ends(result)], false, null);
      mail.disk.content = content;
      await mail.answer(mail.card.id, "allow");
      if (content) await mail.answer((await newCard(mail)).id, "allow");
      await mail.runIs("completed");
      mail.model.assertComplete();
      expect(mail.mail.sent).toHaveLength(content ? 1 : 0);
    },
    60_000,
  );

  it("asks again on the team chat page about a changed file a background helper attached", async () => {
    const steps = [sendsEmail, ends(/logId/)];
    const mail = await draftedEmail(byHelper(steps), true);
    const page = { externalConversationId: mail.conversationId };
    const send = (messageId: string, answer: string) =>
      mail.rpc("externalConversations/answer", { ...page, runId: mail.runId, messageId, answer });
    mail.disk.content = "second version";
    await send(mail.card.id, editedAnswer(mail.card.draft));
    const next = await newCard(mail);
    expect(next.draft).toMatchObject({
      values: { body },
      bcc: ["books@example.test", "legal@example.test"],
      files: [{ hash: hashOf("notes") }, { hash: hashOf("second version") }],
    });
    expect(next.draft.signature).toBeUndefined();
    const { messages } = await mail.rpc<{ messages: ThreadMessage[] }>(
      "externalConversations/asks",
      page,
    );
    expect(messages.map(({ id }) => id)).toEqual([next.id]);
    await send(next.id, unedited(next.draft));
    await mail.runIs("completed");
    expect(steps).toEqual([]);
    expect(mail.mail.uploads).toEqual(["notes", "second version"]);
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("shows the new card after a worker dies between Send and that card", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)]);
    mail.disk.content = "second version";
    const reading = deferred<void>();
    const dead = deferred<Uint8Array>();
    mail.readFile.mockImplementationOnce(() => {
      reading.resolve();
      return dead.promise;
    });
    await mail.answer(mail.card.id, editedAnswer(mail.card.draft));
    await reading.promise;
    await expect(mail.effects()).resolves.toEqual(["approved"]);
    await mail.db.run.update({
      where: { id: mail.runId },
      data: { status: "queued", leaseOwner: null, leaseExpiresAt: null },
    });
    await runAsSystem("worker fixture", () =>
      mail.handles.executor.continueRun(mail.runId, "next-worker"),
    );
    const next = await newCard(mail);
    // The first worker comes back with the file it was reading; its lease is gone.
    dead.resolve(bytes("notes"));
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    expect(await mail.cards()).toHaveLength(2);
    expect(mail.mail.uploads).toEqual(["notes", "second version"]);
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("closes the approval and the old card when posting the new card fails", async () => {
    const other = { recipient_email: "kim@example.test", subject: "Hello", body: "Hi" };
    const mail = await draftedEmail([
      sendsEmail,
      { ...callsOnce({ tool_slug: SEND, arguments: other }), expect: () => undefined },
      ends(/logId/),
    ]);
    mail.disk.content = "second version";
    const { enqueueIn } = mail.handles.jobs;
    const crashed = deferred<void>();
    const failing = vi.spyOn(mail.handles.jobs, "enqueueIn").mockImplementation(async (...job) => {
      const [effect] = await mail.db.externalEffect.findMany({ where: { runId: mail.runId } });
      if (effect?.status !== "approved") return enqueueIn.apply(mail.handles.jobs, job);
      crashed.resolve();
      throw new Error("worker died");
    });
    await mail.answer(mail.card.id, editedAnswer(mail.card.draft));
    await crashed.promise;
    failing.mockRestore();
    // The file is back to the version first shown when the bot emails someone else.
    mail.disk.content = "first version";
    const next = await newCard(mail);
    expect(next.draft.values).toMatchObject({ to: "kim@example.test" });
    await expect(mail.effects()).resolves.toEqual(["completed", "intended"]);
    expect((await mail.cards())[0]!.block).toMatchObject({ answer: "allow", expired: true });
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toEqual([{ ...other, include_signature: true }]);
  }, 60_000);

  /** A card the previous release posted: the full card, with no record of its files. */
  async function asBefore(mail: Awaited<ReturnType<typeof draftedEmail>>) {
    await mail.db.externalEffect.updateMany({
      where: { runId: mail.runId, kind: "runtime_checkpoint" },
      data: { request: {} },
    });
    const { id, blocks } = await mail.db.message.findUniqueOrThrow({ where: { id: mail.card.id } });
    await mail.db.message.update({
      where: { id },
      data: {
        blocks: (blocks as Array<Record<string, unknown>>).map(
          ({ emailDraft: _draft, emailContext: _context, ...block }) => block,
        ) as never,
      },
    });
  }

  it("asks again on a card from before the update, naming its files and signature", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)]);
    await asBefore(mail);
    await mail.answer(mail.card.id, "allow");
    const next = await newCard(mail);
    expect(next.draft).toMatchObject({ files: [{}, {}], signature: true });
    expect(next.block.detail).toContain("could not be compared");
    await expect(mail.emailContext(next)).resolves.toMatchObject({ signature: { text: "Kim" } });
  }, 60_000);

  it("sends no unseen file from a card made before the update", async () => {
    const mail = await draftedEmail([sendsEmail, ends(missing)]);
    await asBefore(mail);
    mail.disk.content = "a different file";
    const read = mail.readFile.getMockImplementation()!;
    let failing = true;
    mail.readFile.mockImplementation(async (...input) => {
      if (!failing || !input[1].endsWith("q4.pdf")) return read(...input);
      failing = false;
      throw new Error("computer busy");
    });
    await mail.answer(mail.card.id, "allow");
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.uploads).toEqual([]);
    expect(mail.mail.sent).toEqual([]);
    expect((await mail.cards())[0]!.block).toMatchObject({ expired: true });
  }, 60_000);

  it.each([
    {
      call: "an address that leads to the bot's own file",
      tool: {
        tool_slug: SEND,
        arguments: { ...full, attachment: ["https://x/../../reports/q4.pdf"] },
      },
    },
    {
      call: "another spelling of the tool",
      tool: { tool_slug: SEND.toLowerCase(), arguments: full },
    },
    {
      call: "an upload that is no email",
      tool: { tool_slug: "GOOGLEDRIVE_UPLOAD_FILE", arguments: { file: "reports/q4.pdf" } },
    },
  ])(
    "asks again about a changed file sent with $call",
    async ({ tool }) => {
      const mail = await draftedEmail([callsOnce(tool), ends(/logId/)], false, "first version", {
        rule: BATCH,
      });
      mail.disk.content = "second version";
      const { card } = mail;
      await mail.answer(card.id, card.draft ? unedited(card.draft) : "allow");
      const next = await newCard(mail);
      expect((await mail.cards())[0]!.block).toMatchObject({ expired: true });
      await mail.answer(next.id, next.draft ? unedited(next.draft) : "allow");
      await mail.runIs("completed");
      expect(mail.mail.uploads.at(-1)).toBe("second version");
      expect(mail.mail.sent).toHaveLength(1);
    },
    60_000,
  );

  it("keeps the approval for the retry when the computer fails to start after Send", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)]);
    const { sandbox } = mail.handles;
    const prepare = sandbox.prepare.bind(sandbox);
    const statuses: string[] = [];
    vi.spyOn(sandbox, "prepare").mockImplementation(async (...input) => {
      if (statuses.length) return prepare(...input);
      statuses.push(...(await mail.effects()));
      throw new Error("503 service unavailable");
    });
    await mail.answer(mail.card.id, unedited(mail.card.draft));
    await expect.poll(() => statuses, { timeout: 15_000 }).toEqual(["approved"]);
    await mail.runIs("queued");
    await expect(mail.effects()).resolves.toEqual(["approved"]);
    await mail.db.run.update({ where: { id: mail.runId }, data: { wakeAt: null } });
    await runAsSystem("worker fixture", () =>
      mail.handles.executor.continueRun(mail.runId, "next-worker"),
    );
    await mail.runIs("completed");
    expect(await mail.cards()).toHaveLength(1);
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("shows the answered email on an editable reply and reads no mailbox after Send", async () => {
    const reply = {
      tool_slug: "GMAIL_REPLY_TO_THREAD",
      arguments: { ...to, thread_id: "t1", message_body: "Here it is.", attachment: FILES },
    };
    const mail = await draftedEmail([callsOnce(reply), ends(/logId/)], false, "first version", {
      rule: BATCH,
    });
    await expect(mail.emailContext(mail.card)).resolves.toMatchObject({
      from: "me@example.test",
      signature: { text: "Kim" },
      answered: { subject: "Q4 numbers", text: "Can you send the report?" },
    });
    expect(mail.mail.reads.toSorted()).toEqual([
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      "GMAIL_LIST_SEND_AS",
    ]);
    const answer = JSON.parse(unedited(mail.card.draft));
    answer.outgoingDraft.body = body;
    await mail.answer(mail.card.id, JSON.stringify(answer));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.reads).toHaveLength(2);
    expect(mail.mail.sent).toMatchObject([
      { recipient_email: "sam@example.test", thread_id: "t1", message_body: body },
    ]);
    // What others wrote stays on the card.
    expect(JSON.stringify(mail.model.requests)).not.toContain("Can you send the report?");
  }, 60_000);

  it.each([
    { email: "a draft", step: sendsEmail },
    { email: "a formatted email", step: callsOnce(inHtml) },
  ])(
    "sends nothing when a file of $email changes during the upload",
    async ({ step }) => {
      const mail = await draftedEmail([step, ends(refused)]);
      mail.mail.uploading = async () => {
        mail.disk.content = "second version";
      };
      await mail.answer(mail.card.id, mail.card.draft ? unedited(mail.card.draft) : "allow");
      await mail.runIs("completed");
      mail.model.assertComplete();
      expect(mail.mail.uploads).toEqual(["notes"]);
      expect(mail.mail.sent).toEqual([]);
      expect((await mail.cards())[0]!.block).toMatchObject({ answer: "allow", expired: true });
    },
    60_000,
  );

  it.each([
    {
      choice: "Send",
      result: /logId/,
      sent: [{ recipient_email: "kim@example.test", include_signature: true }],
    },
    { choice: "Discard", result: /denied/, sent: [] },
  ])(
    "sends nothing when the file is gone, also after $choice on a later card",
    async (later) => {
      const mail = await draftedEmail([
        sendsEmail,
        {
          expect: (request) => expect(lastResult(request)).toMatch(missing),
          response: {
            type: "tool",
            id: "next",
            name: BATCH,
            arguments: {
              tools: [
                {
                  tool_slug: SEND,
                  arguments: { recipient_email: "kim@example.test", subject: "Hello", body: "Hi" },
                },
              ],
            },
          },
        },
        ends(later.result),
      ]);
      mail.disk.content = undefined;
      await mail.answer(mail.card.id, unedited(mail.card.draft));
      await expect.poll(async () => (await mail.cards()).length, { timeout: 15_000 }).toBe(2);
      await mail.runIs("waiting_input");
      expect(mail.mail.sent).toEqual([]);
      const next = (await mail.cards())[1]!;
      expect(next.draft.values).toMatchObject({ to: "kim@example.test" });
      // The first card no longer says Approved.
      expect((await mail.cards())[0]!.block).toMatchObject({ answer: "allow", expired: true });
      await expect(mail.effects()).resolves.toEqual(["completed", "intended"]);
      await mail.answer(next.id, later.choice === "Send" ? unedited(next.draft) : "deny");
      await mail.runIs("completed");
      mail.model.assertComplete();
      expect(mail.mail.sent).toMatchObject(later.sent);
      expect(mail.mail.sent).toHaveLength(later.sent.length);
    },
    60_000,
  );

  it.each(["the first card", "the new card"])(
    "never replays a send whose worker died after Send on %s",
    async (on) => {
      const mail = await draftedEmail([sendsEmail, ends(/outcome is unknown/)]);
      let { card } = mail;
      if (on === "the new card") {
        mail.disk.content = "second version";
        await mail.answer(card.id, editedAnswer(card.draft));
        card = await newCard(mail);
      }
      const shown = await mail.cards();
      const sending = deferred<void>();
      const dead = deferred<void>();
      mail.mail.uploading = () => {
        sending.resolve();
        return dead.promise;
      };
      await mail.answer(card.id, unedited(card.draft));
      await sending.promise;
      await mail.db.run.update({
        where: { id: mail.runId },
        data: { status: "queued", leaseOwner: null, leaseExpiresAt: null },
      });
      await runAsSystem("worker fixture", () =>
        mail.handles.executor.continueRun(mail.runId, "next-worker"),
      );
      await mail.runIs("completed");
      mail.model.assertComplete();
      dead.reject(new Error("worker died"));
      expect(mail.mail.sent).toEqual([]);
      expect(await mail.cards()).toHaveLength(shown.length);
      await expect(mail.effects()).resolves.toEqual(["uncertain"]);
    },
    60_000,
  );

  const PRIVATE = /diagnosis|confidential|clinic|Kim Private|private-me/;
  const REPLY = "Here it is, as you asked.";

  /** A reply to an email only its owner may read, in a chat a second member can open. */
  async function privateReply() {
    const reply = {
      tool_slug: "GMAIL_REPLY_TO_THREAD",
      arguments: { ...to, thread_id: "t1", message_body: REPLY },
    };
    const mail = await draftedEmail(
      [callsOnce(reply), ends(/logId|denied/)],
      false,
      "first version",
      {
        rule: BATCH,
        notifyOnFinish: true,
        prepare: ({ mailbox }) => {
          mailbox.GMAIL_LIST_SEND_AS = async () => ({
            sendAs: [
              { isPrimary: true, sendAsEmail: "private-me@example.test", signature: "Kim Private" },
            ],
          });
          mailbox.GMAIL_FETCH_MESSAGE_BY_THREAD_ID = async () => ({
            messages: [
              {
                messageTimestamp: "2026-12-24T10:00:00Z",
                subject: "My diagnosis",
                sender: "Dr Lee <lee@clinic.example.test>",
                messageText: "Please keep this confidential.",
              },
            ],
          });
        },
      },
    );
    const { db, actor } = mail;
    const signedUp = await mail.signUp("Second member");
    const { userId } = await signedUp.rpc<{ userId: string }>("me");
    const { organizationId } = await db.space.findUniqueOrThrow({ where: { id: actor.spaceId } });
    const member = { organizationId, userId, role: "member", createdAt: new Date() };
    await db.member.create({ data: { id: randomUUID(), ...member } });
    const inSpace = { spaceId: actor.spaceId, userId };
    if (!(await db.spaceMember.findFirst({ where: inSpace })))
      await db.spaceMember.create({
        data: { id: randomUUID(), ...member, spaceId: actor.spaceId } as never,
      });
    const chat = { botId: mail.bot.id };
    const viewer = {
      userId,
      get: signedUp.get,
      post: (path: string, input: unknown) =>
        signedUp.post(path, input, { "x-rakazo-space-id": actor.spaceId }),
      rpc: <T = unknown>(procedure: string, input: unknown = chat) =>
        signedUp.rpc<T>(procedure, input, actor.spaceId),
    };
    return { ...mail, chat, viewer };
  }
  type PrivateReply = Awaited<ReturnType<typeof privateReply>>;

  const zipText = async (response: Response) =>
    Object.values(unzipSync(new Uint8Array(await response.arrayBuffer())))
      .map((file) => strFromU8(file))
      .join("\n");

  /** Every way a card leaves the server, and what shows that the test did get there. */
  const waysOut: Array<[string, string, (mail: PrivateReply) => Promise<unknown>]> = [
    ["the chat", REPLY, ({ viewer }) => viewer.rpc("threads/get")],
    [
      "the live chat",
      REPLY,
      async ({ viewer, chat }) => {
        const response = await viewer.post("/rpc/threads/subscribe", {
          json: { ...chat, cursor: -1 },
        });
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let text = "";
        while (!text.includes(REPLY)) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        await reader.cancel();
        return text;
      },
    ],
    [
      "stored messages and events",
      REPLY,
      async ({ db, card: { threadId } }) => [
        await db.message.findMany({ where: { threadId } }),
        await db.event.findMany({ where: { threadId } }),
      ],
    ],
    [
      "a reply to the card and its quote",
      "What is this?",
      async ({ viewer, rpc, chat, card }) => {
        await rpc("threads/send", {
          ...chat,
          text: "What is this?",
          replyToMessageId: card.id,
        });
        return viewer.rpc("threads/get");
      },
    ],
    [
      "the exported chat",
      "Email Sam the Q4 report.",
      async ({ viewer }) => viewer.rpc("threads/exportMarkdown"),
    ],
    [
      "the exported bot",
      "Mail fixture",
      async ({ owner, bot }) => {
        const made = await owner.post("/api/bots/export", { botIds: [bot.id] });
        const { token } = (await made.json()) as { token: string };
        return zipText(await owner.get(`/api/bots/export?token=${token}`));
      },
    ],
    [
      "a member's account export",
      "Second member",
      async ({ viewer }) => {
        await viewer.post("/api/auth/confirm-identity", { password: "password12" });
        const { token } = await viewer.rpc<{ token: string }>("export/accountToken", {});
        return zipText(await viewer.get(`/api/account/export?token=${token}`));
      },
    ],
    [
      "notifications",
      "needs approval",
      async ({ notices }) => {
        await expect.poll(() => notices.length).toBeGreaterThan(0);
        return notices;
      },
    ],
    [
      "what another bot reads",
      "waiting_input",
      async ({ viewer, db, actor, card }) => {
        const other = await viewer.rpc<{ id: string }>("bots/create", {
          ...{ name: "Reader", title: "", description: "", instructions: "" },
          notifyOnFinish: false,
        });
        const thread = await db.thread.findFirstOrThrow({ where: { botId: other.id } });
        const scope = {
          ...{ spaceId: actor.spaceId, threadId: thread.id, botId: other.id },
          ...{ allowMyChats: true, requesterUserId: viewer.userId },
        };
        const { threadId, id: messageId } = card;
        return runAsTenant({ spaceId: actor.spaceId, userId: viewer.userId }, () =>
          readHistory(db, scope, { threadId, messageId }),
        );
      },
    ],
  ];

  it.each(waysOut)(
    "keeps the answered email, the sender and the signature out of %s",
    async (_way, reached, read) => {
      const mail = await privateReply();
      const text = JSON.stringify(await read(mail));
      expect(text).toContain(reached);
      expect(text).not.toMatch(PRIVATE);
    },
    60_000,
  );

  it("finds the card by what the bot wrote, never by what only its owner may read", async () => {
    const { viewer, db, actor, card } = await privateReply();
    const scope = {
      ...{ spaceId: actor.spaceId, threadId: card.threadId, botId: card.id },
      requesterUserId: viewer.userId,
    };
    const finds = async (query: string) => {
      const app = JSON.stringify(await viewer.rpc("search/query", { q: query }));
      const bot = await runAsTenant(actor, () => searchHistory(db, scope, { query }));
      return [app.includes(card.id), JSON.stringify(bot).includes(card.id)];
    };
    await expect(finds("asked")).resolves.toContain(true);
    for (const word of ["confidential", "diagnosis", "Private"])
      await expect(finds(word)).resolves.toEqual([false, false]);
  }, 60_000);

  it("shows its owner everything in a shared chat, and a member only what everyone may see", async () => {
    const mail = await privateReply();
    const { viewer, card, chat, db } = mail;
    const { access } = await db.bot.findUniqueOrThrow({ where: { id: chat.botId } });
    expect(access).toBe("space");
    const id = card.block.emailContext?.id;
    await expect(mail.emailContext(card)).resolves.toMatchObject({
      from: "private-me@example.test",
      signature: { text: "Kim Private" },
      answered: { subject: "My diagnosis", text: "Please keep this confidential." },
    });
    await expect(viewer.rpc("threads/emailContext", { id })).resolves.toBeNull();
    expect(card.block.emailContext).toEqual({ id, signature: {}, answered: {} });

    // Closed to the member and opened again later, the card says no more than before.
    await db.bot.update({ where: { id: chat.botId }, data: { access: "selected" } });
    await expect(viewer.rpc("threads/get")).rejects.toThrow();
    await db.bot.update({ where: { id: chat.botId }, data: { access: "space" } });
    const shared = JSON.stringify(await viewer.rpc("threads/get"));
    expect(shared).toContain(REPLY);
    expect(shared).not.toMatch(PRIVATE);
    await mail.answer(card.id, unedited(card.draft));
    await mail.runIs("completed");
    await expect(mail.emailContext(card)).resolves.toMatchObject({ signature: {} });
    await expect(viewer.rpc("threads/emailContext", { id })).resolves.toBeNull();
  }, 60_000);

  it.each(["cleared", "pruned"])(
    "deletes what the mailbox said when the chat is %s",
    async (how) => {
      const mail = await privateReply();
      const { db, card } = mail;
      await mail.answer(card.id, "deny");
      await mail.runIs("completed");
      if (how === "cleared") await mail.rpc("threads/clear", mail.chat);
      else {
        const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
        await runAsSystem("prune fixture", () => pruneChatHistory(db, 1, inTwoDays));
      }
      expect(await mail.cards()).toEqual([]);
      const kind = "email_context";
      await expect(db.externalEffect.count({ where: { runId: mail.runId, kind } })).resolves.toBe(
        0,
      );
      await expect(mail.emailContext(card)).resolves.toBeNull();
    },
    60_000,
  );

  it("asks without a mail service that hangs, says so, and shows the files before it sends", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/logId/)], false, "first version", {
      prepare: (client) => {
        client.lookingUp = () => new Promise(() => undefined);
      },
    });
    const { card } = mail;
    expect(card.draft).toBeUndefined();
    expect(card.block.detail).toContain("Attached files could not be checked");
    mail.mail.lookingUp = undefined;
    await mail.answer(card.id, "allow");
    const next = await newCard(mail);
    expect(next.draft.files).toMatchObject([{ name: "notes.txt" }, { name: "q4.pdf" }]);
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("sends nothing when the mail service hangs again after Send, however late it answers", async () => {
    const answers = deferred<void>();
    const mail = await draftedEmail(
      [sendsEmail, ends(/could not be checked, so nothing/)],
      false,
      "first version",
      {
        prepare: (client) => {
          client.lookingUp = () => answers.promise;
        },
      },
    );
    await mail.answer(mail.card.id, "allow");
    await mail.runIs("completed");
    mail.model.assertComplete();
    const [closed] = await mail.cards();
    expect(closed!.block).toMatchObject({ answer: "allow", expired: true });
    answers.resolve();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(mail.cards()).resolves.toEqual([closed]);
    expect(mail.mail.sent).toEqual([]);
    await expect(mail.effects()).resolves.toEqual(["completed"]);
  }, 60_000);
});
