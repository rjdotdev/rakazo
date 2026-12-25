import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { createDb, createThreadEvents, runAsSystem } from "@rakazo/db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalArtifactStore } from "../../storage/artifacts.js";
import type { RunContext } from "../assembly/run-context.js";
import { withRunLease } from "../assembly/run-messages.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import type { ToolCall } from "./run-tool-gate.js";
import { deckTools } from "./run-tools-decks.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

postgres("make_deck (PostgreSQL)", () => {
  const { prisma, pool } = createDb(process.env.DATABASE_URL ?? "");
  const id = `make-deck-${randomUUID()}`;
  const spaceId = `${id}-space`;
  const userId = `${id}-user`;
  const organizationId = `${id}-org`;
  const fixture = <T>(fn: () => Promise<T>) => runAsSystem("test fixture", fn);
  let root = "";
  let store: LocalArtifactStore;
  let run: { id: string; spaceId: string; userId: string; threadId: string; botId: string };

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "rakazo-make-deck-"));
    store = new LocalArtifactStore(root);
    run = await fixture(async () => {
      await prisma.user.create({
        data: { id: userId, name: "Deck tester", email: `${id}@rakazo.test` },
      });
      await prisma.organization.create({
        data: { id: organizationId, name: "Deck tests", slug: id, createdAt: new Date() },
      });
      await prisma.space.create({ data: { id: spaceId, organizationId, name: "Deck tests" } });
      const bot = await prisma.bot.create({
        data: {
          spaceId,
          userId,
          name: "Presenter",
          color: "ink",
          thread: { create: { spaceId, userId } },
        },
        include: { thread: true },
      });
      const threadId = bot.thread!.id;
      const task = await prisma.task.create({
        data: { spaceId, userId, botId: bot.id, threadId, prompt: "Deck", status: "running" },
      });
      return prisma.run.create({
        data: {
          spaceId,
          userId,
          botId: bot.id,
          threadId,
          taskId: task.id,
          status: "running",
          trigger: "user_message",
          leaseOwner: "worker-1",
          leaseFence: 1,
        },
        select: { id: true, spaceId: true, userId: true, threadId: true, botId: true },
      });
    });
  });

  afterAll(async () => {
    try {
      await fixture(async () => {
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      });
      await prisma.$disconnect();
    } finally {
      await pool.end();
      await rm(root, { recursive: true, force: true });
    }
  });

  const context = () => ({
    operationId: `op-${randomUUID()}`,
    traceId: "trace",
    spaceId,
    userId,
    botId: run.botId,
    runId: run.id,
    signal: new AbortController().signal,
  });
  const makeDeck = async (
    args: Record<string, unknown>,
    { fence = 1, trigger = "user_message", asUser = userId } = {},
  ) => {
    const deps = withRunLease(
      { prisma, artifacts: store, events: createThreadEvents(prisma) } as unknown as ExecutorDeps,
      run.id,
      { owner: "worker-1", fence },
    );
    const ctx = {
      deps,
      run: { ...run, userId: asUser, trigger },
      runId: run.id,
      bot: { id: run.botId },
      thread: { id: run.threadId, groupId: null },
      privateMemberUserId: null,
      context: context(),
      source: {},
      secrets: ["hunter2-secret"],
      computer: { available: false },
      tools: { offered: [] },
      state: {},
    } as unknown as RunContext;
    const call = {
      name: "make_deck",
      args,
      executionId: `call-${randomUUID()}`,
      persistEffectResult: async () => true,
      finish: async (result: unknown) => result,
    } as unknown as ToolCall;
    return (await runAsSystem("agent run tool call", () => deckTools.make_deck!(ctx, call))) as {
      artifactId: string;
      error?: string;
    };
  };
  const state = () =>
    fixture(async () => ({
      files: await prisma.artifact.findMany({
        where: { runId: run.id },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, version: true, rootArtifactId: true, storageKey: true },
      }),
      messages: (
        await prisma.message.findMany({
          where: { runId: run.id },
          orderBy: { seq: "asc" },
          select: { blocks: true },
        })
      ).map((message) => message.blocks),
    }));

  const title = { layout: "title", title: "Garden plan" };
  const slides = [title, { layout: "bullets", title: "Why", bullets: ["The roof is empty"] }];

  it("posts one message with a sample of each style", async () => {
    expect(await makeDeck({ title: "Garden", slides })).toEqual({
      ok: true,
      samples: ["Clean", "Bold", "Warm"],
    });
    expect((await state()).messages).toEqual([
      ["Clean", "Bold", "Warm"].map((style) =>
        expect.objectContaining({ kind: "image", name: `Slide sample ${style}.png` }),
      ),
    ]);
  });

  it("sends a change as the next version, keeping its style, its picture and the first file", async () => {
    const photo = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#0a0" } })
      .png()
      .toBuffer();
    const stored = await store.put(
      { name: "roof.png", mimeType: "image/png", bytes: photo },
      context(),
    );
    const { id: photoId } = await fixture(() =>
      prisma.artifact.create({
        data: {
          spaceId,
          userId,
          botId: run.botId,
          name: "roof.png",
          mimeType: "image/png",
          size: photo.length,
          hash: "h",
          storageKey: stored.id,
        },
      }),
    );
    const before = await state();
    const withPicture = [title, { layout: "picture", title: "The roof", picture: "roof" }];
    const first = await makeDeck({
      title: "Garden",
      style: "Warm",
      slides: withPicture,
      images: { roof: photoId },
    });
    const read = await makeDeck({ artifactId: first.artifactId });
    expect(read).toMatchObject({ title: "Garden.pptx", style: "Warm", slides: withPicture });

    const changed = [{ ...title, title: "Garden plan 2027" }, withPicture[1]];
    const second = await makeDeck({ artifactId: first.artifactId, slides: changed });
    expect(await makeDeck({ artifactId: second.artifactId })).toMatchObject({
      style: "Warm",
      slides: changed,
    });
    expect(await makeDeck({ artifactId: first.artifactId })).toMatchObject({ slides: withPicture });
    const after = await state();
    expect(after.files.slice(before.files.length)).toMatchObject([
      { id: first.artifactId, name: "Garden.pptx", version: 1 },
      { id: second.artifactId, name: "Garden.pptx", version: 2, rootArtifactId: first.artifactId },
    ]);
    expect(after.messages.slice(before.messages.length)).toHaveLength(2);
  });

  it("sends nothing for text that does not fit, a missing picture, a secret or a lost run", async () => {
    const before = await state();
    const long = [
      title,
      { layout: "bullets", title: "Why", bullets: Array(10).fill("word ".repeat(90)) },
    ];
    const style = "Clean";
    expect(await makeDeck({ title: "A", style, slides: long })).toMatchObject({
      problems: [expect.stringContaining("Slide 2")],
    });
    expect(
      await makeDeck({
        title: "A",
        style,
        slides: [{ layout: "picture", title: "P", picture: "x" }],
      }),
    ).toMatchObject({ problems: ["Picture x is not in images."] });
    expect(
      await makeDeck({ title: "A", style, slides: [{ ...title, text: "hunter2-secret" }] }),
    ).toMatchObject({ error: expect.stringContaining("secret") });
    const lost = { error: expect.any(String) };
    expect(await makeDeck({ title: "A", style, slides }, { fence: 0 })).toMatchObject(lost);
    expect(await makeDeck({ title: "A", slides }, { fence: 0 })).toMatchObject(lost);
    expect(await state()).toEqual(before);
  });

  it("asks for a style where nobody can pick one", async () => {
    expect(await makeDeck({ title: "A", slides }, { trigger: "tickets" })).toMatchObject({
      error: expect.stringContaining("pass one"),
    });
  });

  it("reads an untouched deck without a run, and refuses an edited or oversized one", async () => {
    const { artifactId } = await makeDeck({ title: "Sent", style: "Clean", slides });
    const { id: _, ...sent } = await fixture(() =>
      prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } }),
    );
    const copy = async (change: Partial<typeof sent>) => {
      const { id } = await fixture(() => prisma.artifact.create({ data: { ...sent, ...change } }));
      return makeDeck({ artifactId: id });
    };
    expect(await copy({ runId: null })).toMatchObject({ style: "Clean", slides });

    // Renames a part inside the file, as saving it in another program can.
    const bytes = Buffer.from(await store.get(sent.storageKey, context()));
    const edited = Buffer.from(
      bytes.toString("latin1").replaceAll("docProps/app.xml", "docProps/new.xml"),
      "latin1",
    );
    const stored = await store.put({ ...sent, bytes: edited }, context());
    const refused = { error: expect.stringContaining("edited since") };
    expect(await copy({ storageKey: stored.id })).toMatchObject(refused);
    expect(await copy({ size: ATTACHMENT_MAX_BYTES + 1 })).toMatchObject(refused);
  });

  it("gives a new deck a free name, and a changed one its own", async () => {
    const make = () => makeDeck({ title: "Q1.5 plan", style: "Clean", slides });
    const [first, second] = [await make(), await make()];
    const changed = await makeDeck({ artifactId: second.artifactId, slides });
    expect((await state()).files.slice(-3)).toMatchObject([
      { id: first.artifactId, name: "Q1.5 plan.pptx", version: 1, rootArtifactId: null },
      { id: second.artifactId, name: "Q1.5 plan 2.pptx", version: 1, rootArtifactId: null },
      { id: changed.artifactId, name: "Q1.5 plan 2.pptx", rootArtifactId: second.artifactId },
    ]);
  });

  it("does not open another person's deck", async () => {
    const { artifactId } = await makeDeck({ title: "Mine", style: "Clean", slides });
    expect(await makeDeck({ artifactId }, { asUser: `${id}-other` })).toEqual({
      error: "No chat file with that artifactId.",
    });
  });
});
