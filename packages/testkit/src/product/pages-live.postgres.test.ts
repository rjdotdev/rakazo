import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InMemoryJobQueue } from "@rakazo/adapters";
import {
  ComposioConnector,
  FakeComposioClient,
  listPiCatalog,
  pageActionJob,
} from "@rakazo/adapters";
import type { AppHandles } from "@rakazo/api/app";
import type { PageDetail, ThreadSnapshot } from "@rakazo/contracts";
import { PAGE_SOURCE_ERROR_CODES, SHARED_PAGE_PATH_PREFIX } from "@rakazo/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BotIntroHarness } from "../discard-bot-intro.js";
import { discardBotIntroFromCreate } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { createModelConnectionFixtureFetch } from "../model-connection-fixture.js";
import { asSystem } from "../system-db.js";

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";
process.env.AGENT_RUNTIME = "scripted";

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const describeLive = hasDb ? describe : describe.skip;
let harness: BotIntroHarness | undefined;

/** A page whose "inbox" source is read live with the given tool and arguments. */
const livePage = (tool: string, args: Record<string, unknown>) =>
  `/* page-sources\n${JSON.stringify({ inbox: { snapshot: { data: { messages: [] } }, live: { tool, args } } })}\n*/\nconst App = () => (\n  <Page title="Inbox">\n    <Metrics metrics={[{ value: "1", label: "Source" }]} />\n  </Page>\n);\nexport default App;\n`;

const message = (subject: string, label: string) => ({
  messageId: `live-${label}-${subject.length}`,
  threadId: `live-${label}-${subject.length}`,
  subject,
  sender: "someone@example.test",
  to: "me@example.test",
  snippet: subject,
  messageText: subject,
  labelIds: [label],
  internalDate: String(Date.UTC(2026, 0, 1)),
});

/** Composio tools carry no read-only metadata, so the test declares the one Gmail read it uses. */
class ReadDeclaringComposio extends ComposioConnector {
  loseReply = false;

  override async *execute(...args: Parameters<ComposioConnector["execute"]>) {
    for await (const event of super.execute(...args)) {
      if (this.loseReply && event.type === "result") throw new Error("Response lost");
      yield event;
    }
  }

  override async discoverTools(...args: Parameters<ComposioConnector["discoverTools"]>) {
    return (await super.discoverTools(...args)).map((tool) =>
      tool.name === "GMAIL_FETCH_EMAILS" ? { ...tool, readOnly: true } : tool,
    );
  }
}

describeLive("live page sources", () => {
  let app: App;
  let stop: () => Promise<void>;
  let fake: FakeComposioClient;
  let connector: ReadDeclaringComposio;
  let jobs: InMemoryJobQueue;
  let connectors: AppHandles["connectors"];
  let dataDir = "";
  const stamp = Date.now();

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-pages-live-"));
    const { createApp } = await import("@rakazo/api/app");
    fake = new FakeComposioClient();
    connector = new ReadDeclaringComposio({ client: fake });
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      modelConnectionFetch: createModelConnectionFixtureFetch(listPiCatalog()),
      composio: connector,
    });
    app = handles.app;
    stop = handles.stop;
    harness = handles;
    jobs = handles.jobs as InMemoryJobQueue;
    connectors = handles.connectors;
  });

  afterAll(async () => {
    try {
      await stop?.();
    } finally {
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const db = () => asSystem(harness!.prisma);

  async function viewer(label: string, options: { connected: boolean; subject?: string }) {
    const email = `live-${label}-${stamp}@example.test`;
    const cookie = await signup(app, email, label);
    await db().user.update({ where: { email }, data: { emailVerified: true } });
    if (options.connected) {
      const begun = await rpc<{ connectionId: string }>(app, cookie, "connections/begin", {
        connectorId: "composio",
        provider: "GMAIL",
        displayName: label,
      });
      await rpc(app, cookie, "connections/complete", begun);
    }
    const { id } = await me(app, cookie);
    if (options.subject) fake.mailboxFor(id)?.messages.push(message(options.subject, "LIVE"));
    return { cookie, email, id };
  }

  /** The owner saves a page through their bot; the owner has no connected app of their own. */
  async function savePage(owner: string, botId: string, source: string, pageId?: string) {
    await sendAndWait(app, owner, botId, {
      text: `call save_page with ${JSON.stringify({ title: "Inbox", source, ...(pageId ? { pageId } : {}) })}`,
    });
    const effect = await db().externalEffect.findFirst({
      where: { kind: "save_page", run: { botId } },
      orderBy: { createdAt: "desc" },
      select: { result: true },
    });
    const result = effect?.result as { pageId?: string; error?: string };
    expect(result.error).toBeUndefined();
    return result.pageId!;
  }

  const read = (cookie: string, body: unknown) => raw(app, cookie, "pages/readSource", body);
  const refusal = async (response: Response) => ({
    status: response.status,
    code: ((await response.json()) as { json?: { code?: string } }).json?.code,
  });

  it("reads each viewer's own account, from the saved page, and refuses everyone else", async () => {
    const owner = await signup(app, `live-owner-${stamp}@example.test`, "Owner");
    const bot = await createBot(app, owner, "Live bot");
    const alice = await viewer("alice", { connected: true, subject: "Alice only" });
    const bruno = await viewer("bruno", { connected: true, subject: "Bruno only" });
    const noApp = await viewer("noapp", { connected: false });
    const outsider = await viewer("outsider", { connected: true, subject: "Outsider only" });

    const pageId = await savePage(
      owner,
      bot.id,
      livePage("GMAIL_FETCH_EMAILS", { label_ids: ["LIVE"], max_results: 5 }),
    );
    await rpc(app, owner, "pages/setVisibility", { pageId, visibility: "people" });
    for (const person of [alice, bruno, noApp]) {
      await rpc(app, owner, "pageReviews/grant", { pageId, email: person.email });
    }
    const input = { pageId, sourceId: "inbox" };

    // (a) the same shared page shows each viewer their own data.
    const forAlice = JSON.stringify(await rpc(app, alice.cookie, "pages/readSource", input));
    const forBruno = JSON.stringify(await rpc(app, bruno.cookie, "pages/readSource", input));
    expect(forAlice).toContain("Alice only");
    expect(forAlice).not.toContain("Bruno only");
    expect(forBruno).toContain("Bruno only");
    expect(forBruno).not.toContain("Alice only");
    expect(fake.executions.filter((run) => run.tool === "GMAIL_FETCH_EMAILS")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: alice.id }),
        expect.objectContaining({ userId: bruno.id }),
      ]),
    );
    expect(fake.executions.some((run) => !run.tool.startsWith("GMAIL_"))).toBe(false);

    // (b) a viewer without the app gets not_connected and nobody else's value.
    const unconnected = await read(noApp.cookie, input);
    const unconnectedText = await unconnected.clone().text();
    expect(await refusal(unconnected)).toEqual({
      status: 403,
      code: PAGE_SOURCE_ERROR_CODES.not_connected,
    });
    for (const leaked of ["Alice only", "Bruno only", "Outsider only", alice.id, bruno.id]) {
      expect(unconnectedText).not.toContain(leaked);
    }

    // (c) anonymous and link viewers are refused.
    const { shareUrl } = await rpc<{ shareUrl: string }>(app, owner, "pages/setVisibility", {
      pageId,
      visibility: "link",
    });
    expect((await read("", input)).status).toBe(401);
    const anonymousLink = await app.request(`${SHARED_PAGE_PATH_PREFIX}${shareUrl.slice(-43)}`);
    expect(anonymousLink.status).toBe(200);
    const shared = await anonymousLink.text();
    for (const stored of ["GMAIL_FETCH_EMAILS", "Alice only", "Bruno only"]) {
      expect(shared).not.toContain(stored);
    }
    const linkViewer = await read(outsider.cookie, input);
    const linkViewerText = await linkViewer.clone().text();
    expect(await refusal(linkViewer)).toEqual({
      status: 403,
      code: PAGE_SOURCE_ERROR_CODES.forbidden,
    });
    expect(linkViewerText).not.toContain("Outsider only");
  });

  it("takes the tool and arguments from the saved version, never from the request", async () => {
    const owner = await signup(app, `live-version-owner-${stamp}@example.test`, "Owner");
    const bot = await createBot(app, owner, "Version bot");
    const reader = await viewer("version", { connected: true, subject: "From version one" });
    fake.mailboxFor(reader.id)?.messages.push(message("From version two", "SECOND"));
    const pageId = await savePage(
      owner,
      bot.id,
      livePage("GMAIL_FETCH_EMAILS", { label_ids: ["LIVE"] }),
    );
    await savePage(
      owner,
      bot.id,
      livePage("GMAIL_FETCH_EMAILS", { label_ids: ["SECOND"] }),
      pageId,
    );
    await rpc(app, owner, "pages/setVisibility", { pageId, visibility: "people" });
    await rpc(app, owner, "pageReviews/grant", { pageId, email: reader.email });
    const input = { pageId, sourceId: "inbox" };
    const before = fake.executions.length;

    expect(JSON.stringify(await rpc(app, reader.cookie, "pages/readSource", input))).toContain(
      "From version two",
    );
    // The grant starts at the version current when it was given.
    expect((await refusal(await read(reader.cookie, { ...input, version: 1 }))).code).toBe(
      PAGE_SOURCE_ERROR_CODES.forbidden,
    );

    // A request that names a tool or arguments is refused before anything runs.
    const executed = fake.executions.length;
    for (const extra of [
      { tool: "GMAIL_SEND_EMAIL" },
      { args: { label_ids: ["INBOX"] } },
      { live: { tool: "GMAIL_LIST_LABELS" } },
    ]) {
      expect((await read(reader.cookie, { ...input, ...extra })).status).toBe(400);
    }
    expect(fake.executions.length).toBe(executed);
    // A source the page never declared is not readable either.
    expect((await refusal(await read(reader.cookie, { ...input, sourceId: "other" }))).code).toBe(
      PAGE_SOURCE_ERROR_CODES.forbidden,
    );

    const ran = fake.executions.slice(before);
    expect(ran.map((run) => [run.tool, run.args])).toEqual([
      ["GMAIL_FETCH_EMAILS", { label_ids: ["SECOND"] }],
    ]);
  });

  it("refuses a write-capable tool at read time", async () => {
    const owner = await signup(app, `live-write-${stamp}@example.test`, "Owner");
    const bot = await createBot(app, owner, "Write bot");
    const reader = await viewer("writer", { connected: true });
    // The owner offers no Gmail tools, so the save passes; each read decides again for its viewer.
    const pageId = await savePage(
      owner,
      bot.id,
      livePage("GMAIL_SEND_EMAIL", { recipient_email: "friend@example.test", subject: "Hi" }),
    );
    await rpc(app, owner, "pages/setVisibility", { pageId, visibility: "people" });
    await rpc(app, owner, "pageReviews/grant", { pageId, email: reader.email });
    const sent = () => fake.mailboxFor(reader.id)?.messages.length;
    const messages = sent();

    const refused = await read(reader.cookie, { pageId, sourceId: "inbox" });
    expect(await refusal(refused)).toEqual({
      status: 403,
      code: PAGE_SOURCE_ERROR_CODES.forbidden,
    });
    expect(fake.executions.some((run) => run.tool === "GMAIL_SEND_EMAIL")).toBe(false);
    expect(sent()).toBe(messages);
  });

  it("runs a page's write action for its owner only, after they allow the declared set", async () => {
    const owner = await viewer("actions-owner", { connected: true });
    const reviewer = await viewer("actions-reviewer", { connected: true });
    const bot = await createBot(app, owner.cookie, "Actions bot");
    const welcome = {
      label: "Send welcome",
      tool: "GMAIL_SEND_EMAIL",
      args: { subject: "Hi", recipient_email: "friend@example.test" },
      inputs: { body: { type: "text", max: 20 } },
    };
    const actionsPage = (actions: Record<string, unknown>) =>
      `/* page-actions\n${JSON.stringify(actions)}\n*/\nconst App = () => (\n  <Page title="Welcome">\n    <RunActionButton label="Send welcome" action="welcome" values={{ body: "Hello" }} />\n  </Page>\n);\nexport default App;\n`;
    const pageId = await savePage(owner.cookie, bot.id, actionsPage({ welcome }));
    const sends = () => fake.executions.filter((run) => run.tool === "GMAIL_SEND_EMAIL");
    const ref = { pageId, version: 1, actionId: "welcome" };
    const call = (proc: string, body: unknown, cookie = owner.cookie) =>
      raw(app, cookie, `pages/${proc}`, body);

    // The viewer code carries no tool and no arguments, and the preview names what will run.
    const shared = await rpc<{ code: string }>(app, owner.cookie, "pages/get", { pageId });
    for (const hidden of ["GMAIL_SEND_EMAIL", "friend@example.test"]) {
      expect(shared.code).not.toContain(hidden);
    }
    type Preview = {
      does: string;
      details: { name: string }[];
      confirmation: string;
      consent: unknown[] | null;
    };
    const preview = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", {
      ...ref,
      values: { body: "Hello" },
    });
    expect(preview.does).toBe("Gmail send email");
    expect(preview.details.map((detail) => detail.name).sort()).toEqual([
      "body",
      "recipient_email",
      "subject",
    ]);
    expect(preview.consent).toHaveLength(1);

    // Nothing runs until the page's actions are allowed.
    const confirmed = { ...ref, values: { body: "Hello" }, confirmation: preview.confirmation };
    expect((await call("runAction", confirmed)).status).toBe(403);
    expect(sends()).toHaveLength(0);
    await rpc(app, owner.cookie, "pages/allowActions", { pageId, version: 1 });
    const offered = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", {
      ...ref,
      values: { body: "Hello" },
    });
    expect(offered.consent).toBeNull();
    const run = { ...confirmed, confirmation: offered.confirmation };

    // Inputs stay within their bounds and name only what the action declares.
    const confirmation = offered.confirmation;
    for (const values of [{ body: "x".repeat(21) }, {}, { body: "Hi", cc: "boss@example.test" }]) {
      expect((await call("runAction", { ...ref, values, confirmation })).status).toBe(400);
    }
    for (const extra of [{ tool: "GMAIL_FETCH_EMAILS" }, { args: { subject: "Else" } }]) {
      expect(
        (await call("runAction", { ...ref, values: { body: "Hi" }, confirmation, ...extra }))
          .status,
      ).toBe(400);
    }
    // Different values than the ones the owner was shown are not what they confirmed.
    expect(
      (await call("runAction", { ...ref, values: { body: "Other" }, confirmation })).status,
    ).toBe(409);
    expect(sends()).toHaveLength(0);

    await rpc(app, owner.cookie, "pages/runAction", run);
    expect(sends().map((sent) => [sent.userId, sent.args])).toEqual([
      [owner.id, { subject: "Hi", recipient_email: "friend@example.test", body: "Hello" }],
    ]);
    // One confirmation, one run: a repeat of the same request runs nothing.
    const identical = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", {
      ...ref,
      values: run.values,
    });
    expect(identical.confirmation).not.toBe(run.confirmation);
    expect((await call("runAction", run)).status).toBe(409);
    expect(sends()).toHaveLength(1);

    // A new version that adds an action changes the declaration, so the owner is asked again.
    const second = {
      label: "Send reminder",
      tool: "GMAIL_SEND_EMAIL",
      args: { subject: "Reminder", recipient_email: "friend@example.test" },
    };
    await savePage(owner.cookie, bot.id, actionsPage({ welcome, second }), pageId);
    // The older version no longer runs, or allows, anything.
    expect((await call("actionPreview", ref)).status).toBe(409);
    expect((await call("allowActions", { pageId, version: 1 })).status).toBe(409);
    expect((await call("runAction", { ...run, confirmation: offered.confirmation })).status).toBe(
      409,
    );
    const again = { ...ref, version: 2, values: { body: "Hello" } };
    const second2 = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", again);
    expect(second2.consent).toHaveLength(2);
    expect((await call("runAction", { ...again, confirmation: second2.confirmation })).status).toBe(
      403,
    );
    expect(sends()).toHaveLength(1);
    await rpc(app, owner.cookie, "pages/allowActions", { pageId, version: 2 });
    const next = { ...again, actionId: "second", values: undefined };
    const reminder = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", next);
    await rpc(app, owner.cookie, "pages/runAction", {
      ...next,
      confirmation: reminder.confirmation,
    });
    expect(sends()).toHaveLength(2);

    // Reviewers and signed-out visitors run nothing, whatever the page says.
    await rpc(app, owner.cookie, "pages/setVisibility", { pageId, visibility: "people" });
    await rpc(app, owner.cookie, "pageReviews/grant", { pageId, email: reviewer.email });
    const asked = { ...again, confirmation: reminder.confirmation };
    for (const proc of ["actionPreview", "allowActions", "runAction"]) {
      expect((await call(proc, asked, reviewer.cookie)).status).toBeGreaterThanOrEqual(400);
      expect((await call(proc, asked, "")).status).toBe(401);
    }
    expect(sends()).toHaveLength(2);

    const saved = await db().pageActionRun.findFirstOrThrow({ where: { pageId, version: 2 } });
    expect(saved).toMatchObject({ status: "succeeded", request: null });
    expect(jobs.keyedJob(`page-action:${saved.id}`)).toBeUndefined();
    const id = crypto.randomUUID();
    await db().pageActionRun.create({
      data: {
        ...saved,
        id,
        status: "pending",
        request: { tool: second.tool, args: second.args },
      },
    });
    await jobs.enqueue(pageActionJob(id));
    await jobs.awaitIdle();
    expect(sends()).toHaveLength(3);
    expect(await db().pageActionRun.findUnique({ where: { id } })).toMatchObject({
      status: "succeeded",
      request: null,
    });

    const uncertain = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", next);
    connector.loseReply = true;
    try {
      expect(
        (await call("runAction", { ...next, confirmation: uncertain.confirmation })).status,
      ).toBe(409);
    } finally {
      connector.loseReply = false;
    }
    const lost = await db().pageActionRun.findFirstOrThrow({
      where: { pageId, status: "uncertain" },
    });
    await jobs.enqueue(pageActionJob(lost.id));
    await jobs.awaitIdle();
    expect((await call("actionPreview", next)).status).toBe(409);
    expect(sends()).toHaveLength(4);
    const outcomes = async () =>
      (await rpc<PageDetail>(app, owner.cookie, "pages/get", { pageId })).actionOutcomes;
    expect(await outcomes()).toMatchObject([
      { actionId: "second", operationId: lost.id, state: "failed" },
    ]);
    expect((await call("get", { pageId }, reviewer.cookie)).status).toBeGreaterThanOrEqual(400);

    const offeredAgain = await rpc<Preview>(app, owner.cookie, "pages/actionPreview", again);
    const discovery = vi
      .spyOn(connectors, "discoverTools")
      .mockRejectedValueOnce(new Error("Unavailable"));
    try {
      const result = await rpc<{ pending: boolean; operationId: string }>(
        app,
        owner.cookie,
        "pages/runAction",
        {
          ...again,
          confirmation: offeredAgain.confirmation,
        },
      );
      expect(result.pending).toBe(true);
      await jobs.awaitIdle();
      expect(await outcomes()).toContainEqual({
        actionId: "welcome",
        operationId: result.operationId,
        state: "done",
      });
      expect(sends()).toHaveLength(5);
    } finally {
      discovery.mockRestore();
    }
  });
});

async function createBot(app: App, cookie: string, name: string) {
  return rpc<{ id: string }>(app, cookie, "bots/create", {
    name,
    title: name,
    description: "tests live page sources",
    instructions: "",
    notifyOnFinish: true,
  });
}

async function me(app: App, cookie: string) {
  const response = await app.request("/api/auth/get-session", { headers: { cookie } });
  return ((await response.json()) as { user: { id: string } }).user;
}

async function signup(app: App, email: string, name: string) {
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:5173" },
    body: JSON.stringify({ email, password: "test-password-123", name }),
  });
  expect(response.status).toBeLessThan(400);
  return sessionCookieHeader(response);
}

async function rpc<T>(app: App, cookie: string, proc: string, body: unknown = {}): Promise<T> {
  const res = await raw(app, cookie, proc, body);
  const text = await res.text();
  const parsed = JSON.parse(text) as { json?: T; error?: { message?: string } };
  if (res.status >= 400 || parsed.error) {
    throw new Error(`${proc} ${res.status}: ${parsed.error?.message ?? text}`);
  }
  return discardBotIntroFromCreate(harness, cookie, proc, parsed.json as T);
}

async function raw(app: App, cookie: string, proc: string, body: unknown) {
  return app.request(`/rpc/${proc}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ json: body }),
  });
}

async function sendAndWait(app: App, cookie: string, botId: string, input: { text: string }) {
  await rpc(app, cookie, "threads/send", { botId, ...input });
  await vi.waitFor(
    async () => {
      const snap = await rpc<ThreadSnapshot>(app, cookie, "threads/get", { botId });
      if (snap.run && !["completed", "failed", "cancelled"].includes(snap.run.status))
        throw new Error("timeout waiting for the run");
    },
    { timeout: 20_000, interval: 100 },
  );
}
