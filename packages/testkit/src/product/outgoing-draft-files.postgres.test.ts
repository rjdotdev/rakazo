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
import {
  answerRunInput,
  pauseRunForInput,
  reopenOutgoingDraft,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const SEND = "GMAIL_SEND_EMAIL";
const BATCH = "COMPOSIO_MULTI_EXECUTE_TOOL";
const FILE = "reports/q4.pdf";
const bytes = (text: string) => new TextEncoder().encode(text);
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

const sendSchema = {
  type: "object",
  properties: {
    attachment: { anyOf: [{ type: "object", file_uploadable: true }, { type: "null" }] },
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
  readonly files = {
    upload: async ({ file }: { file: File }) => {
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

describe.skipIf(!databaseAvailable)("an email draft whose file changed", () => {
  const cleanups: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function draftedEmail(lastResult: RegExp) {
    const model = await startModelEmulator({
      apiKey: "offline-draft-key",
      steps: [
        {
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
                    attachment: FILE,
                  },
                },
              ],
            },
          },
        },
        {
          expect(request) {
            const result = request.messages.findLast((message) => message.role === "tool");
            expect(result?.tool_call_id).toBe("send");
            expect(String(result?.content)).toMatch(lastResult);
          },
          response: { type: "text", text: "Done." },
        },
      ],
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
    const readFile = vi.spyOn(handles.sandbox, "readFile").mockImplementation(async (_box, at) => {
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
    const { runId } = await rpc<{ runId: string }>("threads/send", {
      botId: bot.id,
      text: "Email Sam the Q4 report.",
    });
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
    const effect = () =>
      db.externalEffect.findFirstOrThrow({
        where: { runId, kind: { not: "runtime_checkpoint" } },
      });
    const answer = (messageId: string, value: string) =>
      rpc("threads/answer", { botId: bot.id, runId, messageId, answer: value });
    await runIs("waiting_input");
    const [card] = await cards();
    return {
      actor,
      answer,
      card: card!,
      cards,
      db,
      disk,
      effect,
      handles,
      mail,
      model,
      readFile,
      runId,
      runIs,
    };
  }

  const editedAnswer = (draft: OutgoingDraft) =>
    outgoingDraftSubmission(
      draft,
      { kind: "email", to: "taylor@example.test", subject: "Q4 report", body: "Edited." },
      { bcc: "books@example.test, legal@example.test", signature: false },
    )!;
  const unedited = (draft: OutgoingDraft) =>
    outgoingDraftSubmission(draft, draft.values, outgoingDraftExtras(draft))!;

  it("waits on a new card with the edits kept, then sends once", async () => {
    const mail = await draftedEmail(/logId/);
    const { answer, card, cards, disk, effect, runIs } = mail;
    expect(card.draft).toMatchObject({
      bcc: ["archive@example.test"],
      files: [{ name: "q4.pdf", size: 13, hash: hashOf("first version") }],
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
    expect(mail.mail.uploads).toEqual([]);
    const [old, next] = await cards();
    expect(old!.block).toMatchObject({ status: "answered", expired: true });
    expect(old!.draft).toMatchObject({
      bcc: ["books@example.test", "legal@example.test"],
      signature: false,
    });
    expect(next!.block).toMatchObject({
      status: "pending",
      approvalEffectId: card.block.approvalEffectId,
      detail: expect.stringContaining("file changed"),
    });
    expect(next!.draft).toMatchObject({
      values: { to: "taylor@example.test", body: "Edited." },
      bcc: ["books@example.test", "legal@example.test"],
      files: [{ hash: hashOf("second version") }],
    });
    expect(next!.draft.signature).toBeUndefined();
    await expect(effect()).resolves.toMatchObject({ status: "intended" });

    // Send again on the old card, with the hash of the file nobody has now.
    await expect(answer(old!.id, editedAnswer(card.draft))).rejects.toThrow();
    // The new card does not take the old card's file either.
    await expect(answer(next!.id, editedAnswer(card.draft))).rejects.toThrow();

    const twice = await Promise.allSettled([
      answer(next!.id, unedited(next!.draft)),
      answer(next!.id, unedited(next!.draft)),
    ]);
    expect(twice.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.uploads).toEqual(["second version"]);
    expect(mail.mail.sent).toEqual([
      {
        recipient_email: "taylor@example.test",
        subject: "Q4 report",
        body: "Edited.",
        bcc: ["books@example.test", "legal@example.test"],
        include_signature: false,
        attachment: { name: "q4.pdf", mimetype: "application/pdf", s3key: "uploads/1" },
      },
    ]);
    // One read for each card and one for each Send: the checked bytes are the uploaded bytes.
    expect(mail.readFile.mock.calls.filter(([, at]) => at.endsWith("q4.pdf"))).toHaveLength(3);
    await expect(effect()).resolves.toMatchObject({ status: "completed" });
    expect(await cards()).toHaveLength(2);
  }, 60_000);

  it.each(["discarded", "expired"] as const)(
    "never asks again once the new card is %s",
    async (end) => {
      const mail = await draftedEmail(end === "expired" ? /Nobody answered/ : /denied/);
      mail.disk.content = "second version";
      await mail.answer(mail.card.id, editedAnswer(mail.card.draft));
      await expect.poll(async () => (await mail.cards()).length, { timeout: 15_000 }).toBe(2);
      await mail.runIs("waiting_input");
      const next = (await mail.cards())[1]!;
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
      mail.model.assertComplete();
      expect(await mail.cards()).toHaveLength(2);
      expect(mail.mail.sent).toEqual([]);
      await expect(mail.effect()).resolves.toMatchObject({ status: "denied" });
    },
    60_000,
  );

  it("picks up after a worker dies between the approval and the new card", async () => {
    const mail = await draftedEmail(/logId/);
    const { db, runId } = mail;
    mail.disk.content = "second version";
    const dead = deferred<Uint8Array>();
    const reading = deferred<void>();
    mail.readFile.mockImplementationOnce(() => {
      reading.resolve();
      return dead.promise;
    });
    await mail.answer(mail.card.id, editedAnswer(mail.card.draft));
    await reading.promise;
    // Dying inside the pause that posts the new card undoes the reopened draft with it.
    const { id: effectId } = await mail.effect();
    const run = await db.run.findUniqueOrThrow({ where: { id: runId } });
    const attempt = await db.attempt.findFirstOrThrow({ where: { runId, status: "running" } });
    const target = {
      spaceId: run.spaceId,
      threadId: run.threadId!,
      botId: run.botId,
      runId,
    };
    await expect(
      runAsSystem("dying worker fixture", () =>
        pauseRunForInput(mail.handles.prisma, {
          ...target,
          attemptId: attempt.id,
          leaseOwner: run.leaseOwner!,
          leaseFence: run.leaseFence,
          blocks: [],
          onPaused: async (tx) => {
            await reopenOutgoingDraft(tx, { ...target, effectId, messageId: mail.card.id });
            throw new Error("worker died");
          },
        }),
      ),
    ).rejects.toThrow("worker died");
    await expect(mail.effect()).resolves.toMatchObject({ status: "approved" });
    expect(await mail.cards()).toHaveLength(1);
    expect((await mail.cards())[0]!.block).not.toHaveProperty("expired");
    await db.run.update({
      where: { id: runId },
      data: { status: "queued", leaseOwner: null, leaseExpiresAt: null },
    });
    await runAsSystem("worker fixture", () =>
      mail.handles.executor.continueRun(runId, "next-worker"),
    );
    await mail.runIs("waiting_input");
    // The first worker comes back with the read it was waiting for; its lease is gone.
    dead.resolve(bytes("first version"));
    await mail.handles.awaitIdle?.();
    expect(await mail.cards()).toHaveLength(2);
    expect(mail.mail.sent).toEqual([]);
    await expect(mail.effect()).resolves.toMatchObject({ status: "intended" });
    const next = (await mail.cards())[1]!;
    await mail.answer(next.id, unedited(next.draft));
    await mail.runIs("completed");
    expect(mail.mail.uploads).toEqual(["second version"]);
    expect(mail.mail.sent).toHaveLength(1);
  }, 60_000);

  it("sends nothing and tells the bot when the file is gone", async () => {
    const mail = await draftedEmail(/not found on your computer/);
    mail.disk.content = undefined;
    await mail.answer(mail.card.id, unedited(mail.card.draft));
    await mail.runIs("completed");
    mail.model.assertComplete();
    expect(mail.mail.sent).toEqual([]);
    expect(await mail.cards()).toHaveLength(1);
  }, 60_000);
});
