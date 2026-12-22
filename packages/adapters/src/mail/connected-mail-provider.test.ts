import type {
  ConnectedApiRequest,
  ConnectedConnector,
  MailProvider,
  ManagedConnectorProvider,
} from "@rakazo/adapter-kit";
import { ResponseTooLargeError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { connectedApiUrl } from "../integrations/connected-api.js";
import { ConnectedMailProvider } from "./connected-mail-provider.js";

const owner = { spaceId: "space-1", userId: "owner" };
const row = {
  spaceId: "space-1",
  userId: "owner",
  organizationId: null as string | null,
  status: "connected",
  connectorId: "composio",
  displayName: "me@example.test",
};
const gmail = { ...row, id: "gmail-1", provider: "gmail", providerRef: "ca_gmail" };
const outlook = { ...row, id: "outlook-1", provider: "outlook", providerRef: "ca_outlook" };
const shared = { ...gmail, id: "shared-1", organizationId: "org-1", providerRef: "ca_shared" };

const botMailbox = {
  id: "bot-1",
  provider: "bot" as const,
  address: "helper@bots.test",
  displayName: "Helper",
  unreadCount: 0,
  supportsLabels: true,
};
const notABot = async (): Promise<never> => {
  throw new Error("Mailbox not found");
};
const bot = {
  id: "bot",
  listMailboxes: async () => [botMailbox],
  listThreads: notABot,
  getThread: notABot,
  setThreadState: notABot,
  send: notABot,
  listLabels: notABot,
} as unknown as MailProvider;

type Answer = (request: ConnectedApiRequest) => unknown;
const status = (code: number) => ({ status: code });

/** A provider whose API answers by method and path; `calls` records every request made. */
function setup(answer: Answer, rows = [gmail, outlook, shared]) {
  const calls: ConnectedApiRequest[] = [];
  const opened: string[] = [];
  const connector = {
    openApi: async (connection: ConnectedConnector) => {
      opened.push(connection.id);
      return async (request: ConnectedApiRequest) => {
        calls.push(request);
        const data = answer(request);
        return data && typeof data === "object" && "status" in data
          ? { status: data.status as number, data: null }
          : { status: 200, data };
      };
    },
  } as unknown as ManagedConnectorProvider;
  const matches = (item: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === "object"
        ? (value as { in: unknown[] }).in.includes(item[key])
        : item[key] === value,
    );
  const prisma = {
    space: { findUnique: async () => null },
    spacePolicy: { findUnique: async () => null },
    connection: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((item) => matches(item, where)),
    },
  } as unknown as PrismaClient;
  const provider = new ConnectedMailProvider(bot, {
    prisma,
    connectors: { managed: () => connector },
  });
  return { provider, calls, opened };
}

const gmailHeaders = [
  { name: "From", value: "Dana <dana@example.test>" },
  { name: "To", value: "me@example.test" },
  { name: "Subject", value: "Plans" },
  { name: "Message-ID", value: "<b@example.test>" },
  { name: "References", value: "<a@example.test>" },
];
const gmailMessage = {
  id: "m1",
  threadId: "t1",
  labelIds: ["INBOX", "UNREAD"],
  internalDate: "1000",
  payload: {
    mimeType: "multipart/mixed",
    headers: gmailHeaders,
    parts: [
      {
        partId: "0",
        mimeType: "text/html",
        body: {
          data: Buffer.from('<p>Hello <img src="https://t.test/p.gif"></p>').toString("base64url"),
        },
      },
      {
        partId: "1",
        mimeType: "application/pdf",
        filename: "plan.pdf",
        body: { size: 11 * 1024 * 1024, attachmentId: "a1" },
      },
    ],
  },
};
const gmailAnswer: Answer = ({ path }) => {
  if (path.endsWith("/profile")) return { emailAddress: "me@example.test" };
  if (path.endsWith("/labels/INBOX")) return { threadsUnread: 2 };
  if (path.endsWith("/threads")) return { threads: [{ id: "t1" }] };
  if (path.endsWith("/threads/t1")) return { messages: [gmailMessage] };
  if (path.endsWith("/messages/m1")) return gmailMessage;
  if (path.endsWith("/messages/send")) return { id: "m2", threadId: "t1" };
  return {};
};

describe("connected mailbox ownership", () => {
  it("lists only the caller's own connections, never an organization-shared one", async () => {
    const { provider, opened } = setup(gmailAnswer);

    const mailboxes = await provider.listMailboxes(owner);

    expect(mailboxes.map(({ id }) => id)).toEqual(["bot-1", "gmail-1", "outlook-1"]);
    expect(opened).not.toContain("shared-1");
  });

  it.each([
    ["another member of the Space, admins included", { ...owner, userId: "admin" }, "gmail-1"],
    ["the owner in another Space", { ...owner, spaceId: "space-2" }, "gmail-1"],
    ["anyone, for a shared connection", owner, "shared-1"],
  ])("refuses every call from %s", async (_name, actor, mailboxId) => {
    const { provider, calls } = setup(gmailAnswer);
    const target = { mailboxId, threadId: "t1" };

    for (const call of [
      () => provider.listThreads(actor, { mailboxId, folder: "inbox" }),
      () => provider.getThread(actor, mailboxId, "t1"),
      () => provider.setThreadState(actor, { ...target, read: true }),
      () => provider.send(actor, { mailboxId, to: ["x@example.test"], text: "hi" }),
      () => provider.getAttachment(actor, { mailboxId, messageId: "m1", attachmentId: "1" }),
    ]) {
      await expect(call()).rejects.toThrow("Mailbox not found");
    }
    expect(calls).toEqual([]);
  });
});

describe("connected Gmail", () => {
  it("lists and reads without changing anything in the account", async () => {
    const { provider, calls } = setup(gmailAnswer);

    const threads = await provider.listThreads(owner, { mailboxId: "gmail-1", folder: "inbox" });
    await provider.listThreads(owner, { mailboxId: "gmail-1", folder: "inbox", search: "plans" });
    const detail = await provider.getThread(owner, "gmail-1", "t1");

    expect(threads[0]).toMatchObject({ subject: "Plans", fromName: "Dana", unread: true });
    expect(calls.every(({ method }) => method === "GET")).toBe(true);
    // Markup is reduced to text, so nothing remote is ever loaded.
    expect(detail?.messages[0]).toMatchObject({
      text: "Hello",
      attachments: [{ id: "1", name: "plan.pdf" }],
    });
  });

  it("replies in the same conversation with its threading headers", async () => {
    const { provider, calls } = setup(gmailAnswer);

    await provider.send(owner, {
      mailboxId: "gmail-1",
      to: ["dana@example.test"],
      text: "Yes",
      inReplyToMessageId: "m1",
    });

    const body = calls.at(-1)!.body as { raw: string; threadId: string };
    const raw = Buffer.from(body.raw, "base64url").toString();
    expect(body.threadId).toBe("t1");
    expect(raw).toContain("In-Reply-To: <b@example.test>");
    expect(raw).toContain("References: <a@example.test> <b@example.test>");
    expect(raw).toContain("Subject: Re: Plans");
  });

  it("gives a reply the address the sender asked for", async () => {
    const payload = {
      ...gmailMessage.payload,
      headers: [...gmailHeaders, { name: "Reply-To", value: "Support <support@example.test>" }],
    };
    const { provider } = setup(() => ({ messages: [{ ...gmailMessage, payload }] }));

    const detail = await provider.getThread(owner, "gmail-1", "t1");

    expect(detail?.messages[0]?.replyTo).toEqual(["support@example.test"]);
  });

  it("refuses a file over the size cap before fetching it", async () => {
    const { provider, calls } = setup(gmailAnswer);

    await expect(
      provider.getAttachment(owner, { mailboxId: "gmail-1", messageId: "m1", attachmentId: "1" }),
    ).rejects.toThrow("over 10 MB");
    expect(calls).toHaveLength(1);
  });

  it("reports an oversized answer instead of showing part of it", async () => {
    const { provider } = setup(() => {
      throw new ResponseTooLargeError();
    });

    await expect(provider.getThread(owner, "gmail-1", "t1")).rejects.toThrow("too large");
  });
});

describe("sending from a connected mailbox", () => {
  const draft = { to: ["dana@example.test"], subject: "Hi", text: "Hi" };
  const outlookAnswer =
    (send: () => unknown): Answer =>
    ({ method, path }) => {
      if (path.endsWith("/send")) return send();
      if (path === "/v1.0/me") return { userPrincipalName: "me@example.test" };
      if (method === "POST") return { id: "draft-1", conversationId: "c1" };
      return {};
    };
  const lost = () => {
    throw new DOMException("Timed out", "TimeoutError");
  };

  it.each([
    [
      "gmail-1",
      "a lost answer",
      ({ path }: ConnectedApiRequest) =>
        path.endsWith("/send") ? lost() : gmailAnswer({ method: "GET", path }),
    ],
    [
      "gmail-1",
      "a server error",
      ({ path }: ConnectedApiRequest) =>
        path.endsWith("/send") ? status(503) : gmailAnswer({ method: "GET", path }),
    ],
    ["outlook-1", "a lost answer", outlookAnswer(lost)],
    ["outlook-1", "a server error", outlookAnswer(() => status(504))],
  ])("tries %s once and says it may have sent after %s", async (mailboxId, _name, answer) => {
    const { provider, calls } = setup(answer);

    await expect(provider.send(owner, { mailboxId, ...draft })).rejects.toThrow(
      "may have been sent",
    );
    expect(calls.filter(({ path }) => path.endsWith("/send"))).toHaveLength(1);
  });

  it("replies from Outlook through the original message, so it stays in the conversation", async () => {
    const { provider, calls } = setup(outlookAnswer(() => status(202)));

    const sent = await provider.send(owner, {
      mailboxId: "outlook-1",
      ...draft,
      inReplyToMessageId: "AAMk=1",
    });

    expect(sent.threadId).toBe("c1");
    expect(calls.filter(({ method }) => method !== "GET").map(({ path }) => path)).toEqual([
      "/v1.0/me/messages/AAMk%3D1/createReply",
      "/v1.0/me/messages/draft-1",
      "/v1.0/me/messages/draft-1/send",
    ]);
  });
});

describe("connected Outlook", () => {
  const message = (id: string, folder: string, isRead: boolean, at: string) => ({
    id,
    conversationId: "c1",
    parentFolderId: folder,
    isRead,
    receivedDateTime: at,
  });
  const sent = message("s1", "sent", true, "2026-01-01T00:00:00Z");
  const reply = message("r1", "inbox", false, "2026-01-02T00:00:00Z");

  it("summarizes a listed conversation from every folder, not only the one listed", async () => {
    const { provider } = setup(({ path, query }) => {
      const folder = /\/mailFolders\/(\w+)$/.exec(path)?.[1];
      if (folder) return { id: { sentitems: "sent" }[folder] ?? folder };
      return { value: query?.$filter ? [sent, reply] : [sent] };
    });

    const [thread] = await provider.listThreads(owner, {
      mailboxId: "outlook-1",
      folder: "sent",
    });

    expect(thread).toMatchObject({ unread: true, messageCount: 2, lastMessageId: "r1" });
  });
});

describe("a failing connection", () => {
  it("keeps bot and other mailboxes listed", async () => {
    const { provider } = setup((request) => (request.path.startsWith("/gmail") ? status(401) : {}));

    const mailboxes = await provider.listMailboxes(owner);

    expect(mailboxes.map(({ id }) => id)).toEqual(["bot-1", "gmail-1", "outlook-1"]);
    await expect(
      provider.listThreads(owner, { mailboxId: "gmail-1", folder: "inbox" }),
    ).rejects.toThrow("Reconnect this account");
  });
});

describe("connectedApiUrl", () => {
  it("reaches only the app's own host and the exact path asked for", () => {
    const get = (path: string) => ({ method: "GET" as const, path });

    expect(connectedApiUrl("gmail", get("/gmail/v1/users/me/profile")).host).toBe(
      "gmail.googleapis.com",
    );
    for (const path of ["//evil.test/x", "https://evil.test/x", "/a/%2e%2e/b", "/a/..", "/a?b=1"]) {
      expect(() => connectedApiUrl("gmail", get(path))).toThrow("Unsupported");
    }
    expect(() => connectedApiUrl("slack", get("/x"))).toThrow("Unsupported");
  });
});
