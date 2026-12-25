import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  ComposioConnector,
  EmailEmulator,
  FakeComposioClient,
  listPiCatalog,
  PipedreamConnector,
  ThirdPartyConnectorEmulator,
} from "@rakazo/adapters";
import { callRequestClientNonce } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { createThreadMessage } from "@rakazo/db";
import { disposableDatabaseEnv } from "../cli/postgres.js";
import { runProcess } from "../cli/process.js";
import { sessionCookieHeader } from "../index.js";
import { createModelConnectionFixtureFetch } from "../model-connection-fixture.js";
import { ensureMcpServer } from "./mcp-server-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const REPORT_DIR = path.join(ROOT, "test-report", "mobile-screenshots");
const DATA_DIR = path.join(ROOT, ".tmp", "mobile-screenshots-data");
const FLOW_DIR = path.join(ROOT, "apps", "mobile", ".maestro");
const EMAIL = "mobile-screenshots@example.test";
const PASSWORD = "test-password-123";
const API_PORT = 3110;
const DEVICE_CONTROL_PORT = 3111;
const HOST_API_URL = `http://127.0.0.1:${API_PORT}`;
const DEVICE_CONTROL_URL = `http://127.0.0.1:${DEVICE_CONTROL_PORT}`;
const EXPAND_NOTIFICATIONS_URL = `${DEVICE_CONTROL_URL}/expand-notifications`;
/** Files the native-features flow picks through the system photo and document pickers. */
const PICKER_FILES = {
  image: "rakazo-fixture.png",
  pdf: "rakazo-fixture.pdf",
  notesA: "notes-a.txt",
  notesB: "notes-b.txt",
  longA: "meeting-notes-from-the-launch.txt",
  longB: "budget-and-timeline-overview.txt",
};
const WEB_ORIGIN = "http://127.0.0.1:5180";
/** Flows to run, in order. `keepApp` continues on the screen the flow before it left. */
const FLOWS: {
  name: string;
  window?: { size: string; density: string };
  keepApp?: boolean;
  after?: () => Promise<unknown>;
}[] = [
  { name: "message-box" },
  { name: "message-box-paste" },
  { name: "message-box-files", after: () => dragFirstFile("files", 3) },
  { name: "message-box-files-send", keepApp: true },
  { name: "message-box-rows", after: dragAcrossRows },
  { name: "message-box-bot" },
  // Last: it connects a model and changes the language.
  { name: "message-box-looks" },
];

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

/** Capture app screenshots and the notification demo against an isolated, disposable backend. */
async function main() {
  process.chdir(ROOT);
  configureEnvironment();
  await rm(REPORT_DIR, { recursive: true, force: true });
  await rm(DATA_DIR, { recursive: true, force: true });
  await mkdir(REPORT_DIR, { recursive: true });
  await mkdir(DATA_DIR, { recursive: true });

  execFileSync("pnpm", ["--filter", "@rakazo/db", "exec", "prisma", "migrate", "deploy"], {
    cwd: path.join(ROOT, "packages", "db"),
    env: process.env,
    stdio: "inherit",
  });
  const thirdParties = new ThirdPartyConnectorEmulator();
  const pipedream = new PipedreamConnector(
    {
      clientId: "fake-client-id",
      clientSecret: "fake-client-secret",
      projectId: "fake-project-id",
      environment: "development",
      identitySecret: process.env.ENCRYPTION_KEY!,
    },
    { fetch: thirdParties.fetch, resolveHostname: thirdParties.resolveHostname },
  );
  const { createApp } = await import("@rakazo/api/app");
  const handles = await createApp({
    databaseUrl: process.env.DATABASE_URL!,
    dataDir: DATA_DIR,
    apiHost: "0.0.0.0",
    apiUrl: HOST_API_URL,
    composio: new ComposioConnector({ client: new FakeComposioClient() }),
    pipedream,
    email: new EmailEmulator(),
    modelConnectionFetch: createModelConnectionFixtureFetch(listPiCatalog()),
    remoteConnectors: {
      fetch: thirdParties.fetch,
      resolveHostname: thirdParties.resolveHostname,
    },
  });

  const fixture = await seedFixture(handles.app, handles.prisma);
  const server = serve({
    fetch: handles.app.fetch,
    hostname: "0.0.0.0",
    port: API_PORT,
  }) as Server;
  const deviceControl = startDeviceControlServer(handles.app, handles.prisma, fixture);

  try {
    await waitForHealth(`${HOST_API_URL}/health`, 15_000);
    await pushPickerFiles();
    // One failed flow does not hide the pictures of the others.
    const failed: string[] = [];
    for (const { name, window, keepApp, after } of FLOWS) {
      try {
        if (!keepApp) await settleApp();
        if (window) resizeEmulator(window.size, window.density);
        await runFlow(name, fixture);
        await after?.();
      } catch (error) {
        console.error(`Flow ${name} failed`, error);
        failed.push(name);
      } finally {
        if (window) resizeEmulator("reset", "reset");
      }
    }
    if (failed.length) throw new Error(`Failed flows: ${failed.join(", ")}`);
    await writeFile(
      path.join(REPORT_DIR, "summary.json"),
      `${JSON.stringify({ ok: true }, null, 2)}\n`,
    );
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await new Promise<void>((resolve, reject) => {
      deviceControl.close((error) => (error ? reject(error) : resolve()));
    }).catch(() => undefined);
    await handles.stop().catch(() => undefined);
    await rm(DATA_DIR, { recursive: true, force: true });
  }
}

/**
 * Stop the app left by the previous flow and let Android finish removing its task. A flow
 * that clears app data during that teardown has its fresh launch killed with the old task.
 */
async function settleApp() {
  execFileSync("adb", ["shell", "am", "force-stop", "com.rakazo.app"], { stdio: "inherit" });
  await new Promise((resolve) => setTimeout(resolve, 10_000));
}

function resizeEmulator(size: string, density: string) {
  execFileSync("adb", ["shell", "wm", "size", size], { stdio: "inherit" });
  execFileSync("adb", ["shell", "wm", "density", density], { stdio: "inherit" });
}

async function runFlow(flow: string, fixture: Awaited<ReturnType<typeof seedFixture>>) {
  await runProcess(
    "maestro",
    [
      "test",
      "--no-ansi",
      "--flatten-debug-output",
      "--debug-output",
      path.join(REPORT_DIR, "debug", flow),
      "--test-output-dir",
      REPORT_DIR,
      "--format",
      "HTML",
      "--output",
      path.join(REPORT_DIR, `${flow}.html`),
      "-e",
      `RAKAZO_MOBILE_API_URL=http://10.0.2.2:${API_PORT}`,
      "-e",
      `RAKAZO_SCREENSHOT_EMAIL=${EMAIL}`,
      "-e",
      `RAKAZO_SCREENSHOT_PASSWORD=${PASSWORD}`,
      "-e",
      `RAKAZO_SCREENSHOT_BOT_ID=${fixture.botId}`,
      "-e",
      `RAKAZO_SCREENSHOT_GROUP_ID=${fixture.groupId}`,
      "-e",
      `RAKAZO_SCREENSHOT_WRITER_ID=${fixture.writerId}`,
      "-e",
      `RAKAZO_SCREENSHOT_ROUTINE_ID=${fixture.routineId}`,
      "-e",
      "RAKAZO_NOTIFICATION_VIDEO=notification-demo",
      "-e",
      `RAKAZO_EXPAND_NOTIFICATIONS_URL=${EXPAND_NOTIFICATIONS_URL}`,
      "-e",
      `RAKAZO_DEVICE_CONTROL_URL=${DEVICE_CONTROL_URL}`,
      path.join(FLOW_DIR, `${flow}.yaml`),
    ],
    process.env,
  );
}

/**
 * Maestro host-side helpers for what a flow cannot do on the device itself: expand the
 * Android shade without flaky status-bar swipes, share text in from another app, ring
 * the user from the Researcher, and connect the scripted voice provider.
 */
function startDeviceControlServer(
  app: App,
  prisma: PrismaClient,
  fixture: Awaited<ReturnType<typeof seedFixture>>,
): Server {
  const routes: Record<string, (query: URLSearchParams) => Promise<unknown>> = {
    "/expand-notifications": () => adb(["shell", "cmd", "statusbar", "expand-notifications"]),
    "/share-text": (query) =>
      adb([
        "shell",
        "am start -a android.intent.action.SEND -t text/plain",
        `--es android.intent.extra.TEXT '${madeUpText(Number(query.get("length")))}'`,
        "-n com.rakazo.app/.MainActivity",
      ]),
    // Real key presses, so cut and paste go through Android's clipboard: "113-29,279" is Ctrl+A,
    // then Paste.
    "/keys": async (query) => {
      for (const event of query.get("events")!.split(",")) {
        const codes = event.split("-");
        await adb(["shell", "input", codes.length > 1 ? "keycombination" : "keyevent", ...codes]);
      }
    },
    "/keyboard-shown": async () => {
      const state = execFileSync("adb", ["shell", "dumpsys", "input_method"], { encoding: "utf8" });
      if (!state.includes("mInputShown=true")) throw new Error("The keyboard is not shown");
    },
    "/stop-bot": () => rpc(app, fixture.cookie, "threads/stop", { botId: fixture.botId }),
    "/show-model": async () => {
      const model = { provider: "openrouter", modelId: "anthropic/claude-fable-5.1" };
      await rpc(app, fixture.cookie, "models/connect", {
        ...model,
        apiKey: "fixture-openrouter-key",
      });
      await rpc(app, fixture.cookie, "models/setDefault", model);
      await rpc(app, fixture.cookie, "preferences/update", {
        chatPreferences: { composerModelPicker: true },
      });
    },
    "/ring": () => ringFromResearcher(prisma, fixture),
    "/connect-voice": () =>
      rpc(app, fixture.cookie, "voice/connect", {
        provider: "scripted",
        apiKey: "fixture-voice-key",
      }),
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "", DEVICE_CONTROL_URL);
    const route = req.method === "GET" ? routes[url.pathname] : undefined;
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    route(url.searchParams).then(
      () => {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("ok");
      },
      (error: unknown) => {
        console.error(`Device control ${req.url} failed`, error);
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("failed");
      },
    );
  });
  server.listen(DEVICE_CONTROL_PORT, "127.0.0.1");
  return server;
}

function adb(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    execFile("adb", args, { timeout: 15_000 }, (error) => (error ? reject(error) : resolve()));
  });
}

/** Exactly this many characters; a share trims its ends, so neither end is a space. */
function madeUpText(length: number) {
  return `${"Made-up line of text. ".repeat(Math.ceil(length / 22)).slice(0, length - 1)}.`;
}

type Chip = { name: string; left: number; top: number };

/** The Remove buttons of the box's files in reading order, from Android's own screen dump. */
function fileChips(): Chip[] {
  execFileSync("adb", ["shell", "uiautomator", "dump", "/sdcard/window.xml"], { stdio: "inherit" });
  const xml = execFileSync("adb", ["exec-out", "cat", "/sdcard/window.xml"], { encoding: "utf8" });
  const chips = [
    ...xml.matchAll(/content-desc="Remove ([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g),
  ].map(([, name, left, top, , bottom]) => ({
    name: name!,
    left: Number(left),
    top: (Number(top) + Number(bottom)) / 2,
  }));
  // Chips of one row differ a little in height, rows by a whole chip.
  return chips.sort((a, b) => (Math.abs(a.top - b.top) > 90 ? a.top - b.top : a.left - b.left));
}

/** Holds the first file, moves it onto the last one and lets go, with a picture of each step. */
async function dragFirstFile(prefix: string, count: number) {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const picture = async (name: string) =>
    writeFile(
      path.join(REPORT_DIR, `${name}.png`),
      execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 32 * 1024 * 1024 }),
    );
  const finger = (action: string, x: number, y: number) =>
    adb(["shell", "input", "motionevent", action, String(Math.round(x)), String(Math.round(y))]);

  const before = fileChips();
  const [first, last] = [before[0], before.at(-1)];
  if (before.length !== count || !first || !last)
    throw new Error(
      `Expected ${count} files, found: ${before.map((chip) => chip.name).join(", ")}`,
    );
  // The file itself is to the left of its Remove button.
  const from = { x: first.left - 60, y: first.top };
  const to = { x: last.left - 40, y: last.top + 50 };
  await finger("DOWN", from.x, from.y);
  await pause(1_000);
  await picture(`${prefix}-02-held`);
  // Halfway and at the end, once the other files have made room.
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await finger("MOVE", from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part);
    if (part !== 0.5 && part !== 1) continue;
    await pause(600);
    await picture(`${prefix}-${part === 1 ? "03b-dragged-to-end" : "03-dragged-halfway"}`);
  }
  await finger("UP", to.x, to.y);
  await pause(1_500);
  await picture(`${prefix}-04-new-order`);

  const after = fileChips();
  const order = after.map((chip) => chip.name);
  const expected = [...before.slice(1), first].map((chip) => chip.name);
  if (order.join() !== expected.join())
    throw new Error(`Expected ${expected.join(", ")} after the drag, found ${order.join(", ")}`);
  return { before, after };
}

/** The same drag, where the files need another number of rows; the pictures show the finger's file. */
async function dragAcrossRows() {
  const rows = (chips: Chip[]) =>
    chips.filter((chip, index) => index === 0 || chip.top - chips[index - 1]!.top > 90).length;
  const { before, after } = await dragFirstFile("rows", 4);
  if (rows(before) === rows(after))
    throw new Error(`Expected the drag to change the number of rows, still ${rows(after)}`);
}

/** A ringing call request, as the bot's call_user tool writes it, without a model run. */
async function ringFromResearcher(
  prisma: PrismaClient,
  fixture: Awaited<ReturnType<typeof seedFixture>>,
) {
  const callId = randomUUID();
  await createThreadMessage(prisma, {
    threadId: fixture.threadId,
    role: "bot",
    botId: fixture.botId,
    clientNonce: callRequestClientNonce(callId),
    blocks: [
      {
        kind: "call_request",
        callId,
        reason: "The fixture launch checklist changed.",
        opening: "Hi, the launch checklist changed.",
        status: "ringing",
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      },
    ],
  });
}

/** Put a small image and PDF where the system photo and document pickers list them. */
async function pushPickerFiles() {
  const dir = path.join(DATA_DIR, "picker");
  await mkdir(dir, { recursive: true });
  // A 1x1 PNG and a one-page PDF, generated so the repo carries no binary fixtures.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  await writeFile(path.join(dir, PICKER_FILES.image), png);
  await writeFile(path.join(dir, PICKER_FILES.pdf), onePagePdf("Rakazo fixture PDF"));
  await writeFile(path.join(dir, PICKER_FILES.notesA), "Made-up notes A\n");
  await writeFile(path.join(dir, PICKER_FILES.notesB), "Made-up notes B\n");
  await writeFile(path.join(dir, PICKER_FILES.longA), "Made-up meeting notes\n");
  await writeFile(path.join(dir, PICKER_FILES.longB), "Made-up budget\n");
  const targets = [
    [PICKER_FILES.image, "/sdcard/Pictures"],
    [PICKER_FILES.pdf, "/sdcard/Download"],
    [PICKER_FILES.notesA, "/sdcard/Download"],
    [PICKER_FILES.notesB, "/sdcard/Download"],
    [PICKER_FILES.longA, "/sdcard/Download"],
    [PICKER_FILES.longB, "/sdcard/Download"],
  ] as const;
  for (const [name, folder] of targets) {
    execFileSync("adb", ["push", path.join(dir, name), `${folder}/${name}`], { stdio: "inherit" });
    execFileSync(
      "adb",
      [
        "shell",
        `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${folder}/${name}`,
      ],
      { stdio: "inherit" },
    );
  }
}

function onePagePdf(text: string) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 18 Tf 40 100 Td (${text}) Tj ET`.length} >>\nstream\nBT /F1 18 Tf 40 100 Td (${text}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}

export function configureEnvironment() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for the isolated mobile screenshot fixture");
  }
  // The fixture owns DATABASE_URL's database: Prisma migrates DATABASE_MIGRATION_URL first and
  // reloads `.env`, so an inherited one must be overwritten, not deleted.
  Object.assign(process.env, disposableDatabaseEnv(process.env.DATABASE_URL));
  Object.assign(process.env, {
    NODE_ENV: "test",
    WAKEUP_DRIVER: "memory",
    SANDBOX_PROVIDER: "fake",
    AGENT_RUNTIME: "scripted",
    COMPOSIO_API_KEY: "",
    BETTER_AUTH_SECRET: "mobile-screenshot-auth-secret-32chars",
    ENCRYPTION_KEY: "mobile-screenshot-encryption-key-32chars",
    SCREEN_PROXY_SECRET: "mobile-screenshot-screen-secret-32chars",
    BETTER_AUTH_URL: HOST_API_URL,
    WEB_ORIGIN,
    API_HOST: "0.0.0.0",
    API_PORT: String(API_PORT),
    API_URL: HOST_API_URL,
    DATA_DIR,
    SIGNUPS_ENABLED: "true",
    SIGNUP_ALLOWLIST: "",
    // Incoming calls ring through the open app's call feed, so no push service is needed.
    PHONE_CALLS_ENABLED: "true",
    CI: "1",
  });
}

async function seedFixture(app: App, prisma: PrismaClient) {
  const cookie = await signup(app);
  const researcher = await rpc<{ id: string }>(app, cookie, "bots/create", {
    name: "Researcher",
    title: "Product research",
    description: "Finds evidence and keeps fixture notes organized.",
    instructions: "Find evidence and summarize it clearly.",
    notifyOnFinish: true,
  });
  const writer = await rpc<{ id: string }>(app, cookie, "bots/create", {
    name: "Writer",
    title: "Clear writing",
    description: "Turns research into concise drafts.",
    instructions: "Write concise drafts from the available evidence.",
    notifyOnFinish: true,
  });
  const support = await rpc<{ id: string }>(app, cookie, "bots/create", {
    name: "Support",
    title: "Customer support",
    description: "Prepares friendly customer replies.",
    instructions: "Prepare accurate and friendly customer replies.",
    notifyOnFinish: false,
  });
  const archived = await rpc<{ id: string }>(app, cookie, "bots/create", {
    name: "Archived fixture",
    title: "Archived",
    description: "A recoverable archived bot for account screenshots.",
    instructions: "Remain archived.",
    notifyOnFinish: true,
  });
  await rpc(app, cookie, "bots/archive", { botId: archived.id });
  for (const botId of [writer.id, support.id]) {
    await rpc(app, cookie, "bots/update", { botId, pinned: true });
  }

  const group = await rpc<{ id: string }>(app, cookie, "groups/create", {
    name: "Launch team",
    botIds: [researcher.id, writer.id, support.id],
  });
  const routine = await rpc<{ id: string }>(app, cookie, "routines/create", {
    botId: researcher.id,
    name: "Weekly fixture review",
    prompt: "Review the fixture launch notes and summarize the open questions.",
    crons: ["0 9 * * 1"],
    timezone: "UTC",
    active: true,
    notify: true,
  });

  const botThread = await prisma.thread.findUniqueOrThrow({ where: { botId: researcher.id } });
  const groupThread = await prisma.thread.findUniqueOrThrow({ where: { groupId: group.id } });
  const question = await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "user",
    blocks: [{ kind: "text", text: "Summarize the fixture launch checklist." }],
  });
  await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "bot",
    botId: researcher.id,
    blocks: [{ kind: "text", text: "The fixture workspace is ready." }],
  });
  await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "bot",
    botId: researcher.id,
    blocks: [
      {
        kind: "text",
        text: [
          "| Step | Owner | Status |",
          "| --- | --- | ---: |",
          "| Quotes | Dana | Done |",
          "| Changelog | Sam | In review |",
          "| Announcement draft for the launch | Writer | Waiting |",
        ].join("\n"),
      },
    ],
  });
  await createThreadMessage(prisma, {
    threadId: groupThread.id,
    role: "user",
    blocks: [{ kind: "text", text: "Coordinate the fixture launch plan." }],
  });
  await createThreadMessage(prisma, {
    threadId: groupThread.id,
    role: "bot",
    botId: writer.id,
    blocks: [{ kind: "text", text: "The fixture launch plan is ready." }],
  });

  const task = await prisma.task.create({
    data: {
      spaceId: botThread.spaceId,
      userId: botThread.userId,
      botId: researcher.id,
      threadId: botThread.id,
      prompt: "Prepare the fixture workspace",
      status: "completed",
    },
  });
  const run = await prisma.run.create({
    data: {
      spaceId: botThread.spaceId,
      userId: botThread.userId,
      botId: researcher.id,
      threadId: botThread.id,
      taskId: task.id,
      status: "completed",
      trigger: "user",
      modelProvider: "scripted",
      modelId: "scripted",
      sourceMessageId: question.id,
      startedAt: new Date(Date.now() - 2_000),
      completedAt: new Date(),
    },
  });
  // A peer exchange: Researcher messages Writer, and Writer's update wakes a peer run.
  await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "bot",
    botId: researcher.id,
    runId: run.id,
    blocks: [
      {
        kind: "bot_message_sent",
        toBotId: writer.id,
        toBotName: "Writer",
        text: "Draft the fixture launch note.",
      },
    ],
  });
  const peerRun = await prisma.run.create({
    data: {
      spaceId: botThread.spaceId,
      userId: botThread.userId,
      botId: researcher.id,
      threadId: botThread.id,
      taskId: task.id,
      status: "completed",
      trigger: "bot_message",
      modelProvider: "scripted",
      modelId: "scripted",
      startedAt: new Date(Date.now() - 1_000),
      completedAt: new Date(),
    },
  });
  await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "user",
    runId: peerRun.id,
    markUnread: false,
    blocks: [
      {
        kind: "bot_message_received",
        fromBotId: writer.id,
        fromBotName: "Writer",
        text: "The fixture launch note is drafted.",
      },
    ],
  });
  await createThreadMessage(prisma, {
    threadId: botThread.id,
    role: "bot",
    botId: researcher.id,
    runId: peerRun.id,
    markUnread: false,
    blocks: [{ kind: "text", text: "Update from Writer: The fixture launch note is drafted." }],
  });
  await ensureMcpServer(prisma, {
    spaceId: botThread.spaceId,
    userId: botThread.userId,
    botIds: [researcher.id, writer.id],
  });

  return {
    botId: researcher.id,
    writerId: writer.id,
    groupId: group.id,
    routineId: routine.id,
    threadId: botThread.id,
    cookie,
  };
}

async function signup(app: App) {
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "Screenshot User" }),
  });
  if (!response.ok) throw new Error(`Fixture signup failed with ${response.status}`);
  const cookie = sessionCookieHeader(response);
  if (!cookie) throw new Error("Fixture signup did not return a session cookie");
  return cookie;
}

async function rpc<T>(app: App, cookie: string, procedure: string, body: unknown = {}): Promise<T> {
  const response = await app.request(`/rpc/${procedure}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      origin: WEB_ORIGIN,
    },
    body: JSON.stringify({ json: body }),
  });
  const text = await response.text();
  const parsed = JSON.parse(text) as { json?: T; error?: { message?: string } };
  if (!response.ok || parsed.error) {
    throw new Error(`${procedure} ${response.status}: ${parsed.error?.message ?? text}`);
  }
  return parsed.json as T;
}

async function waitForHealth(url: string, timeoutMs: number) {
  const startedAt = Date.now();
  let lastError = "no response";
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Mobile screenshot API did not become ready: ${lastError}`);
}

// Runs as a CLI, not when a test imports the module for its environment helpers.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
