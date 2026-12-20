import { createRouterClient } from "@orpc/server";
import type { ArtifactStore, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { ObjectStorageUnavailableError } from "@rakazo/adapters";
import type { Actor, LabFeature } from "@rakazo/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { mountMailEmlRoute } from "./mail.js";

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "owner@example.test",
  isDeploymentOwner: true,
};

function fakeEmail() {
  return { send: vi.fn(async () => {}) } as unknown as TransactionalEmailProvider & {
    send: ReturnType<typeof vi.fn>;
  };
}

function setupRouter(deps: {
  email?: TransactionalEmailProvider;
  botEmail?: TransactionalEmailProvider;
}) {
  const bot = { id: "bot-1", spaceId: actor.spaceId, userId: actor.userId, name: "Mybot" };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    user: {
      findUnique: vi.fn(async () => ({
        email: actor.email,
        emailVerified: true,
        deactivatedAt: null,
        botEmailDailyLimit: 10,
        botEmailRepliesEnabled: false,
        botEmailAllowedRecipients: [],
      })),
    },
    botEmailSend: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      aggregate: vi.fn(async () => ({ _sum: { recipientCount: 0 } })),
      create: vi.fn(async () => ({ id: "send-1" })),
    },
  };
  return createRouterClient(
    createRouter({
      ...deps,
      prisma: {
        space: { findUnique: async () => null },
        bot: { findFirst: vi.fn(async () => ({ ...bot, emailAddress: { name: "mybot" } })) },
        botEmailAddress: { findUnique: vi.fn(async () => ({ name: "mybot" })) },
        botEmailMessage: {
          create: vi.fn(
            async ({ data }: { data: { id: string; threadId: string; messageId: string } }) => ({
              id: data.id,
              threadId: data.threadId,
              messageId: data.messageId,
            }),
          ),
        },
        $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      },
      events: {},
      env: { inboundEmailDomain: "bots.example.test", deploymentLabs: ["mail"] },
    } as unknown as RouterDeps),
    { context: { actor } },
  );
}

const draft = { mailboxId: "bot-1", to: [actor.email], subject: "Hello", text: "Hi there" };

describe("mail.send", () => {
  it("sends through the bot email provider, not the account email provider", async () => {
    const email = fakeEmail();
    const botEmail = fakeEmail();

    const result = await setupRouter({ email, botEmail }).mail.send(draft);

    expect(result.from).toBe("mybot@bots.example.test");
    expect(botEmail.send).toHaveBeenCalledOnce();
    expect(botEmail.send.mock.calls[0]?.[0]).toMatchObject({
      from: '"Mybot" <mybot@bots.example.test>',
    });
    expect(email.send).not.toHaveBeenCalled();
  });

  it("refuses to send when only account email is configured", async () => {
    const email = fakeEmail();

    await expect(setupRouter({ email }).mail.send(draft)).rejects.toThrow(
      "This server can't send email.",
    );
    expect(email.send).not.toHaveBeenCalled();
  });
});

describe("GET /api/mail/messages/:messageId/eml", () => {
  const authEnv = {
    webOrigin: "https://app.example.test",
    authUrl: "https://app.example.test",
    apiUrl: "https://app.example.test",
    nodeEnv: "test" as const,
  };
  const sampleMessage = {
    id: "msg-1",
    botId: "bot-1",
    threadId: "thread-1",
    messageId: "<msg-1@example.test>",
    references: ["<root@example.test>"],
    fromAddress: "sender@example.test",
    fromName: "Sender",
    to: ["mybot@bots.example.test"],
    cc: ["cc@example.test"],
    subject: 'Q4 Report: "Final"\r\nBcc: evil@attacker.test',
    text: "See attached.",
    sent: false,
    verified: true,
    readAt: null,
    archivedAt: null,
    receivedAt: new Date("2026-12-20T12:00:00.000Z"),
    attachments: [
      {
        name: "report.pdf",
        artifactId: "art-1",
        mimeType: "application/pdf",
        size: 3,
      },
    ],
    labels: [],
  };

  function setupEmlApp(options?: {
    session?: { actor: Actor; spacePaused?: boolean; userLabs?: string[] } | null;
    deploymentLabs?: LabFeature[];
    bot?: { id: string; spaceId: string; userId: string } | null;
    message?: typeof sampleMessage | null;
    artifactBytes?: Uint8Array | Error;
  }) {
    const app = new Hono();
    const bot =
      options?.bot === undefined
        ? { id: "bot-1", spaceId: actor.spaceId, userId: actor.userId, name: "Mybot" }
        : options.bot;
    const message = options?.message === undefined ? sampleMessage : options.message;
    const prisma = {
      space: { findUnique: vi.fn(async () => null) },
      bot: {
        findFirst: vi.fn(
          async ({ where }: { where: { id: string; spaceId: string; userId: string } }) => {
            if (!bot) return null;
            if (
              bot.id !== where.id ||
              bot.spaceId !== where.spaceId ||
              bot.userId !== where.userId
            ) {
              return null;
            }
            return { ...bot, emailAddress: { name: "mybot" } };
          },
        ),
      },
      botEmailMessage: {
        findFirst: vi.fn(
          async ({ where }: { where: { id: string; spaceId: string; botId: string } }) => {
            if (!message) return null;
            if (message.id !== where.id || message.botId !== where.botId) return null;
            return message;
          },
        ),
      },
      artifact: {
        findFirst: vi.fn(async () => ({
          id: "art-1",
          spaceId: actor.spaceId,
          botId: "bot-1",
          groupId: null,
          storageKey: "art-key-1",
          name: "report.pdf",
          mimeType: "application/pdf",
          size: 3,
        })),
      },
      user: {
        findUnique: vi.fn(async () => ({ labs: [] })),
      },
    };
    const artifacts = {
      get: vi.fn(async () => {
        if (options?.artifactBytes instanceof Error) throw options.artifactBytes;
        return options?.artifactBytes ?? new Uint8Array([37, 80, 68]);
      }),
    } as unknown as ArtifactStore;

    mountMailEmlRoute(
      app,
      {
        prisma: prisma as unknown as RouterDeps["prisma"],
        artifacts,
        env: {
          inboundEmailDomain: "bots.example.test",
          deploymentLabs: options?.deploymentLabs ?? ["mail"],
        },
      },
      async () =>
        options?.session === undefined
          ? { actor, spacePaused: false, userLabs: ["mail"] }
          : options.session,
      authEnv,
    );

    return { app, prisma, artifacts };
  }

  it("refuses unauthenticated requests with 401 and no-store", async () => {
    const { app } = setupEmlApp({ session: null });
    const res = await app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses cross-site cookie GET requests with 403", async () => {
    const { app } = setupEmlApp();
    const res = await app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1", {
      headers: { cookie: "session=abc", "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses requests when mail lab is disabled or space is paused", async () => {
    const noLab = setupEmlApp({
      deploymentLabs: [],
      session: { actor, spacePaused: false, userLabs: [] },
    });
    const noLabRes = await noLab.app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(noLabRes.status).toBe(403);
    expect(noLabRes.headers.get("cache-control")).toBe("no-store");

    const paused = setupEmlApp({
      session: { actor, spacePaused: true, userLabs: ["mail"] },
    });
    const pausedRes = await paused.app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(pausedRes.status).toBe(403);
    expect(pausedRes.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 400 without mailboxId and 404 for another user's mailbox or missing message", async () => {
    const { app } = setupEmlApp();
    const badRes = await app.request("/api/mail/messages/msg-1/eml");
    expect(badRes.status).toBe(400);

    const otherOwner = setupEmlApp({
      bot: { id: "bot-1", spaceId: "space-2", userId: "user-2" },
    });
    const otherRes = await otherOwner.app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(otherRes.status).toBe(404);
    expect(otherRes.headers.get("cache-control")).toBe("no-store");

    const missing = setupEmlApp({ message: null });
    const missingRes = await missing.app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(missingRes.status).toBe(404);
  });

  it("exports an authorized message as message/rfc822 with sanitized filename and attachment", async () => {
    const { app, artifacts } = setupEmlApp();
    const res = await app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("message/rfc822");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="Q4-Report-Final-Bcc-evilattacker.test.eml"',
    );
    expect(artifacts.get).toHaveBeenCalledOnce();

    const body = await res.text();
    expect(body).toContain('From: "Sender" <sender@example.test>\r\n');
    expect(body).toContain("Content-Type: multipart/mixed;");
    expect(body).toContain('filename="report.pdf"');
    expect(body).toContain(Buffer.from([37, 80, 68]).toString("base64"));
    expect(body).not.toContain("\r\nBcc:");
  });

  it("still exports the message if an attachment artifact cannot be loaded", async () => {
    const { app } = setupEmlApp({ artifactBytes: new Error("missing blob") });
    const res = await app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("message/rfc822");
    const body = await res.text();
    expect(body).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(body).toContain("See attached.");
  });

  it("returns 503 when attachment storage is temporarily unavailable", async () => {
    const { app } = setupEmlApp({ artifactBytes: new ObjectStorageUnavailableError() });
    const res = await app.request("/api/mail/messages/msg-1/eml?mailboxId=bot-1");
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
