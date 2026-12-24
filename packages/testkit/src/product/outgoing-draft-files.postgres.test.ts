import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ComposioConnector, FakeComposioClient, PiAgentRuntime } from "@rakazo/adapters";
import type { MessageBlock, OutgoingDraft } from "@rakazo/contracts";
import {
  outgoingDraftAnswer,
  outgoingDraftExtras,
  outgoingDraftSubmission,
} from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { answerRunInput, runAsSystem, runAsTenant } from "@rakazo/db";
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
    include_signature: { type: "boolean", default: true },
  },
};

/** A mailbox reached the way a real session reaches it, through the batch tool. */
class MailClient extends FakeComposioClient {
  readonly uploads: string[] = [];
  readonly tools = {
    getRawComposioToolBySlug: async () => ({
      toolkit: { slug: "gmail" },
      inputParameters: sendSchema,
    }),
  } as unknown as NonNullable<ComposioConnector["client"]>["tools"];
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
/** The bot does what the error says: the same call, with the arguments it handed back. */
const callsAgain: ModelEmulatorStep = {
  expect(request) {
    const result = JSON.parse(lastResult(request));
    expect(result.error).toMatch(/changed.*nothing was sent.*Call the tool again/);
  },
  response: (request) => ({
    type: "tool",
    id: "again",
    name: BATCH,
    arguments: JSON.parse(lastResult(request)).approved,
  }),
};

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

describe.skipIf(!databaseAvailable)("an email draft whose file changed", () => {
  const cleanups: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function draftedEmail(steps: ModelEmulatorStep[]) {
    const model = await startModelEmulator({
      apiKey: "offline-draft-key",
      steps,
    });
    cleanups.push(() => model.close());
    const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-draft-files-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    const mail = new MailClient();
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
      encryptionKey: "offline-draft-files-encryption-key",
    });
    cleanups.push(() => handles.stop());
    const db = asSystem(handles.prisma);
    const disk = { content: "first version" as string | undefined };
    vi.spyOn(handles.sandbox, "readFile").mockImplementation(async (_box, at) => {
      if (at.endsWith("notes.txt")) return bytes("notes");
      if (!at.endsWith("q4.pdf") || disk.content === undefined) throw new Error("not found");
      return bytes(disk.content);
    });
    const signup = await handles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        email: `draft-files-${randomUUID()}@rakazo.test`,
        password: "password12",
        name: "Draft files fixture",
      }),
    });
    const cookie = sessionCookieHeader(signup);
    const rpc = async <T>(procedure: string, input: unknown = {}): Promise<T> => {
      const response = await handles.app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin },
        body: JSON.stringify({ json: input }),
      });
      const body = (await response.json()) as { json?: T; error?: { message?: string } };
      if (response.status >= 400 || body.error)
        throw new Error(`${procedure}: ${body.error?.message ?? response.status}`);
      return body.json as T;
    };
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
      notifyOnFinish: false,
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
        matchValue: SEND,
      },
    });
    await rpc("threads/send", { botId: bot.id, text: "Email Sam the Q4 report." });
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
          block.kind === "ask" ? [{ id, threadId, block, draft: block.outgoingDraft! }] : [],
        ),
      );
    };
    const effects = async () =>
      (
        await db.externalEffect.findMany({
          where: { runId, kind: { not: "runtime_checkpoint" } },
          orderBy: { createdAt: "asc" },
        })
      ).map(({ status }) => status);
    const answer = (messageId: string, value: string) =>
      rpc("threads/answer", { botId: bot.id, runId, messageId, answer: value });
    const [card] = await cards();
    return {
      actor,
      answer,
      card: card!,
      cards,
      db,
      disk,
      effects,
      handles,
      mail,
      model,
      runId,
      runIs,
    };
  }

  // Text that looks like a credential, which a connector error would have redacted.
  const body = "Edited. Door token=1234";
  const editedAnswer = (draft: OutgoingDraft) =>
    outgoingDraftSubmission(
      draft,
      { kind: "email", to: "taylor@example.test", subject: "Q4 report", body },
      { bcc: "books@example.test, legal@example.test", signature: false },
    )!;
  const unedited = (draft: OutgoingDraft) =>
    outgoingDraftSubmission(draft, draft.values, outgoingDraftExtras(draft))!;

  it("sends nothing, then sends the approved email once from a new card", async () => {
    const mail = await draftedEmail([sendsEmail, callsAgain, ends(/logId/)]);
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
    await expect(answer(card.id, outgoingDraftAnswer(card.draft.values))).rejects.toThrow();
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
    await answer(card.id, editedAnswer(card.draft));
    await expect.poll(async () => (await cards()).length, { timeout: 15_000 }).toBe(2);
    await runIs("waiting_input");
    expect(mail.mail.sent).toEqual([]);
    expect(mail.mail.uploads).toEqual(["notes"]);
    await expect(effects()).resolves.toEqual(["completed", "intended"]);
    const next = (await cards())[1]!;
    expect(next.block.approvalEffectId).not.toBe(card.block.approvalEffectId);
    expect(next.draft).toMatchObject({
      values: { to: "taylor@example.test", subject: "Q4 report", body },
      bcc: ["books@example.test", "legal@example.test"],
      files: [{ hash: hashOf("notes") }, { hash: hashOf("second version") }],
    });
    expect(next.draft.signature).toBeUndefined();

    // The new card does not take the old card's file.
    await expect(answer(next.id, editedAnswer(card.draft))).rejects.toThrow();
    const twice = await Promise.allSettled([
      answer(next.id, unedited(next.draft)),
      answer(next.id, unedited(next.draft)),
    ]);
    expect(twice.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.uploads).toEqual(["notes", "notes", "second version"]);
    expect(mail.mail.sent).toEqual([
      {
        recipient_email: "taylor@example.test",
        subject: "Q4 report",
        body,
        bcc: ["books@example.test", "legal@example.test"],
        include_signature: false,
        attachment: [
          { name: "notes.txt", mimetype: "text/plain", s3key: "uploads/2" },
          { name: "q4.pdf", mimetype: "application/pdf", s3key: "uploads/3" },
        ],
      },
    ]);
    await expect(effects()).resolves.toEqual(["completed", "completed"]);
  }, 60_000);

  it("gives the same call a card of its own when nothing was edited", async () => {
    const mail = await draftedEmail([sendsEmail, callsAgain, ends(/logId/)]);
    mail.disk.content = "second version";
    await mail.answer(mail.card.id, unedited(mail.card.draft));
    await expect.poll(async () => (await mail.cards()).length, { timeout: 15_000 }).toBe(2);
    await mail.runIs("waiting_input");
    expect(mail.mail.sent).toEqual([]);
    const next = (await mail.cards())[1]!;
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("checks the file of an email a background helper drafted", async () => {
    const steps = [sendsEmail, callsAgain, ends(/logId/)];
    const mail = await draftedEmail(byHelper(steps));
    mail.disk.content = "second version";
    await mail.answer(mail.card.id, unedited(mail.card.draft));
    await expect.poll(async () => (await mail.cards()).length, { timeout: 15_000 }).toBe(2);
    await mail.runIs("waiting_input");
    expect(mail.mail.sent).toEqual([]);
    const next = (await mail.cards())[1]!;
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    expect(steps).toEqual([]);
    expect(mail.mail.uploads).toEqual(["notes", "notes", "second version"]);
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("sends nothing when the file is gone", async () => {
    const mail = await draftedEmail([
      sendsEmail,
      callsAgain,
      ends(/q4\.pdf was not found on your computer/),
    ]);
    mail.disk.content = undefined;
    await mail.answer(mail.card.id, unedited(mail.card.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toEqual([]);
    expect(await mail.cards()).toHaveLength(1);
  }, 60_000);

  it("never replays a send whose worker died", async () => {
    const mail = await draftedEmail([sendsEmail, ends(/outcome is unknown/)]);
    const sending = deferred<void>();
    const dead = deferred<void>();
    mail.mail.uploading = () => {
      sending.resolve();
      return dead.promise;
    };
    await mail.answer(mail.card.id, unedited(mail.card.draft));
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
    expect(await mail.cards()).toHaveLength(1);
    await expect(mail.effects()).resolves.toEqual(["uncertain"]);
  }, 60_000);
});
