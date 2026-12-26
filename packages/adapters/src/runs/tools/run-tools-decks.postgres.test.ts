import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ATTACHMENT_MAX_BYTES, SLIDE_SAMPLE_MIME_TYPE } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { createDb, createThreadEvents, runAsSystem } from "@rakazo/db";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

  // A server without the PDF program, whatever the machine running this has.
  beforeEach(() => {
    vi.stubEnv("PATH", path.join(root, "none"));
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
    {
      fence = 1,
      trigger = "user_message",
      asUser = userId,
      inRun = run,
      groupId = null as string | null,
      privateMemberUserId = null as string | null,
      conversationThreadId = undefined as string | undefined,
      maxUploadSizeBytes = ATTACHMENT_MAX_BYTES,
    } = {},
  ) => {
    const deps = withRunLease(
      {
        prisma,
        artifacts: store,
        events: createThreadEvents(prisma),
        maxUploadSizeBytes,
      } as unknown as ExecutorDeps,
      inRun.id,
      { owner: "worker-1", fence },
    );
    const ctx = {
      deps,
      run: { ...inRun, userId: asUser, trigger },
      runId: inRun.id,
      bot: { id: inRun.botId },
      thread: { id: inRun.threadId, groupId },
      privateMemberUserId,
      context: context(),
      source: { conversationThreadId },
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
      name: string;
      error?: string;
      problems?: string[];
      pdf?: string;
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
      samples: ["Clean", "Bold", "Warm"].map((style) => ({
        style,
        artifactId: expect.any(String),
      })),
    });
    expect((await state()).messages).toEqual([
      ["Clean", "Bold", "Warm"].map((style) =>
        expect.objectContaining({
          kind: "image",
          name: `Slide sample ${style}.png`,
          mimeType: SLIDE_SAMPLE_MIME_TYPE,
        }),
      ),
    ]);
  });

  it("never versions a file with a sample, even one with its name", async () => {
    await fixture(() =>
      prisma.artifact.create({
        data: {
          spaceId,
          userId,
          botId: run.botId,
          name: "Slide sample Warm.png",
          mimeType: "image/png",
          size: 1,
          hash: "h",
          storageKey: "saved",
        },
      }),
    );
    await makeDeck({ title: "Garden", slides });
    expect((await state()).files.slice(-3)).toMatchObject(
      ["Clean", "Bold", "Warm"].map((style) => ({
        name: `Slide sample ${style}.png`,
        version: 1,
        rootArtifactId: null,
      })),
    );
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
    const withPicture = [title, { layout: "picture", title: "The roof", picture: "roof" }];
    const sample = async (images: object) => {
      await makeDeck({ title: "Garden", slides: withPicture, images });
      return store.get((await state()).files.at(-1)!.storageKey, context());
    };
    expect(await sample({ roof: photoId })).not.toEqual(await sample({}));
    const before = await state();
    const first = await makeDeck({
      title: "Garden",
      style: "Warm",
      slides: withPicture,
      images: { roof: photoId },
    });
    const read = await makeDeck({ artifactId: first.artifactId });
    expect(read).toMatchObject({ name: "Garden.pptx", style: "Warm", slides: withPicture });

    const changed = [{ ...title, title: "Garden plan 2027" }, withPicture[1]];
    const second = await makeDeck({ artifactId: first.artifactId, slides: changed });
    expect(second).toMatchObject({ name: "Garden v2.pptx", slides: 2 });
    expect(await makeDeck({ artifactId: second.artifactId })).toMatchObject({
      name: "Garden v2.pptx",
      style: "Warm",
      slides: changed,
    });
    expect(await makeDeck({ artifactId: first.artifactId })).toMatchObject({ slides: withPicture });
    const after = await state();
    expect(after.files.slice(before.files.length)).toMatchObject([
      { id: first.artifactId, name: "Garden.pptx", version: 1 },
      {
        id: second.artifactId,
        name: "Garden v2.pptx",
        version: 2,
        rootArtifactId: first.artifactId,
      },
    ]);
    expect(after.messages.slice(before.messages.length)).toHaveLength(2);
  });

  it("sends nothing for text that does not fit, a missing picture, a secret or a lost run", async () => {
    const before = await state();
    const long = [
      title,
      { layout: "bullets", title: "Why", bullets: Array(12).fill("word ".repeat(90)) },
    ];
    const style = "Clean";
    expect(await makeDeck({ title: "A", style, slides: long })).toMatchObject({
      problems: [expect.stringMatching(/^Slide 2.*continue on another slide/)],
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
    expect(
      await makeDeck({ title: "A", style, slides }, { maxUploadSizeBytes: 9_000 }),
    ).toMatchObject({ problems: [expect.stringContaining("use fewer or smaller pictures")] });
    const lost = { error: expect.any(String) };
    expect(await makeDeck({ title: "A", style, slides }, { fence: 0 })).toMatchObject(lost);
    expect(await makeDeck({ title: "A", slides }, { fence: 0 })).toMatchObject(lost);
    expect(await state()).toEqual(before);
  });

  it("names every missing picture and text that does not fit before it loads any picture", async () => {
    const picture = (name: string) => ({ layout: "picture", title: "P", picture: name });
    const long = { layout: "bullets", title: "Why", bullets: Array(12).fill("word ".repeat(90)) };
    const { problems } = await makeDeck({
      title: "A",
      style: "Clean",
      slides: [picture("constructor"), long, picture("bad")],
      images: { bad: "no-such-file" },
    });
    expect(problems).toEqual([
      expect.stringMatching(/^Slide 2/),
      "Picture constructor is not in images.",
    ]);
    const loaded = await makeDeck({
      title: "A",
      style: "Clean",
      slides: [picture("bad")],
      images: { bad: "no-such-file" },
    });
    expect(loaded.problems).toEqual([
      expect.stringMatching(/^Image bad: /),
      expect.stringContaining("bullets instead"),
    ]);
  });

  it("sends samples without a picture that cannot be loaded, and says which", async () => {
    const before = await state();
    const sent = await makeDeck({
      title: "Garden",
      slides: [title, { layout: "picture", title: "The roof", picture: "roof" }],
      images: { roof: "no-such-file" },
    });
    expect(sent).toMatchObject({ ok: true, samples: [{}, {}, {}] });
    expect(sent.problems?.[0]).toMatch(/^Image roof: /);
    expect((await state()).messages).toHaveLength(before.messages.length + 1);
  });

  it("keeps colors and notes through a change, until a style is chosen without colors", async () => {
    const colors = { background: "0B3D2E", text: "FFFFFF", accent: "F2C14E" };
    const withNotes = [{ ...title, notes: "Welcome everyone" }, slides[1]];
    const first = await makeDeck({ title: "Green", style: "Bold", colors, slides: withNotes });
    const read = ({ artifactId }: { artifactId: string }) => makeDeck({ artifactId });
    expect(await read(first)).toMatchObject({ style: "Bold", colors, slides: withNotes });
    const second = await makeDeck({ artifactId: first.artifactId, slides: withNotes.slice(0, 1) });
    expect(await read(second)).toMatchObject({ colors, slides: withNotes.slice(0, 1) });
    const third = await makeDeck({ artifactId: second.artifactId, style: "Warm" });
    expect(await read(third)).not.toHaveProperty("colors");

    const sample = async (args: object) => {
      await makeDeck({ title: "Green", slides, ...args });
      return store.get((await state()).files.at(-1)!.storageKey, context());
    };
    expect(await sample({ colors })).not.toEqual(await sample({}));
    expect(
      await makeDeck({ title: "Pale", slides, colors: { ...colors, text: "0B4D3E" } }),
    ).toMatchObject({ problems: [expect.stringContaining("too close to the background")] });
  });

  it("renames a deck within its history, and counts on from an uploaded file's own name", async () => {
    const first = await makeDeck({ title: "Draft", style: "Clean", slides });
    const second = await makeDeck({ artifactId: first.artifactId, title: "Final" });
    const third = await makeDeck({ artifactId: second.artifactId, slides });
    expect((await state()).files.slice(-2)).toMatchObject([
      { name: "Final v2.pptx", version: 2, rootArtifactId: first.artifactId },
      { id: third.artifactId, name: "Final v3.pptx", version: 3, rootArtifactId: first.artifactId },
    ]);
    const { id: _, ...sent } = await fixture(() =>
      prisma.artifact.findUniqueOrThrow({ where: { id: first.artifactId } }),
    );
    const upload = await fixture(() =>
      prisma.artifact.create({ data: { ...sent, runId: null, name: "Other v2.pptx" } }),
    );
    const changed = await makeDeck({ artifactId: upload.id, slides });
    expect(changed.name).toBe("Other v3.pptx");
    expect((await makeDeck({ artifactId: changed.artifactId, slides })).name).toBe("Other v4.pptx");
  });

  it("keeps a change to an older version from dropping a newer one, unless it goes back on purpose", async () => {
    const colors = { background: "0B3D2E", text: "FFFFFF", accent: "F2C14E" };
    const change = (args: object) => makeDeck({ slides: [title], ...args });
    const first = await makeDeck({ title: "Terrace", style: "Bold", colors, slides });
    // Both were made from the first file, and neither knew of the other.
    const both = await Promise.all([
      change({ artifactId: first.artifactId, title: "Terrace" }),
      change({ artifactId: first.artifactId, title: "Balcony" }),
    ]);
    const second = both.find(({ error }) => !error)!;
    const newest = { artifactId: second.artifactId, name: second.name };
    const refused = { error: expect.stringContaining("Read that one"), newest };
    expect(both).toContainEqual(refused);
    expect(await change({ artifactId: first.artifactId })).toEqual(refused);
    expect(await makeDeck({ artifactId: first.artifactId })).toMatchObject({ newest, slides });
    expect(await makeDeck({ artifactId: second.artifactId })).not.toHaveProperty("newest");

    const back = await makeDeck({ artifactId: first.artifactId, newest: second.artifactId });
    expect(back).toMatchObject({ ok: true, name: "Terrace v3.pptx" });
    expect(await makeDeck({ artifactId: back.artifactId })).toMatchObject({ colors, slides });
    const late = { artifactId: first.artifactId, newest: second.artifactId };
    expect(await change(late)).toMatchObject({ newest: { artifactId: back.artifactId } });
  });

  it("says what a sample does not show", async () => {
    const sent = await makeDeck({ title: "Done", slides: [{ ...title, text: "Soil ✅" }] });
    expect(sent).toMatchObject({ ok: true, problems: [expect.stringContaining("not show ✅;")] });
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

  it("counts a deck that came by email as the first version of its change", async () => {
    const { artifactId } = await makeDeck({ title: "Mail", style: "Clean", slides });
    const { id: _, ...sent } = await fixture(() =>
      prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } }),
    );
    const mailed = await fixture(() =>
      prisma.artifact.create({
        data: { ...sent, runId: null, name: "Mailed.pptx", standalone: true },
      }),
    );
    await makeDeck({ artifactId: mailed.id, slides });
    expect((await state()).files.at(-1)).toMatchObject({
      name: "Mailed v2.pptx",
      version: 2,
      rootArtifactId: mailed.id,
    });
    expect((await makeDeck({ title: "Mailed", style: "Clean", slides })).name).toBe("Mailed.pptx");
  });

  it("gives a new deck a free name, and each change its version's name", async () => {
    const make = (name: string) => makeDeck({ title: name, style: "Clean", slides });
    const [first, second] = [await make("Q1.5: plan"), await make("Q1.5: plan..")];
    const change = ({ artifactId }: { artifactId: string }) => makeDeck({ artifactId, slides });
    const changes = [await change(second)];
    changes.push(await change(changes[0]!));
    changes.push(await change(changes[1]!));
    const taken = await make("Q1.5 plan 2 v2");
    const root = second.artifactId;
    expect((await state()).files.slice(-6)).toMatchObject([
      { id: first.artifactId, name: "Q1.5 plan.pptx", version: 1, rootArtifactId: null },
      { id: root, name: "Q1.5 plan 2.pptx", version: 1, rootArtifactId: null },
      { name: "Q1.5 plan 2 v2.pptx", version: 2, rootArtifactId: root },
      { name: "Q1.5 plan 2 v3.pptx", version: 3, rootArtifactId: root },
      { name: "Q1.5 plan 2 v4.pptx", version: 4, rootArtifactId: root },
      { id: taken.artifactId, name: "Q1.5 plan 2 v2 2.pptx", version: 1, rootArtifactId: null },
    ]);
  });

  it("sends a PDF with a new deck, and with a change or alone when asked", async () => {
    const make = (args: object) => makeDeck({ slides, ...args });
    const lastMessage = async () => {
      const blocks = (await state()).messages.at(-1) as { name: string }[];
      return blocks.map((block) => block.name);
    };
    const without = await make({ title: "Plain", style: "Clean" });
    expect(without).toMatchObject({ ok: true, pdf: expect.stringContaining("No PDF") });
    expect(await lastMessage()).toEqual(["Plain.pptx"]);
    expect(await makeDeck({ artifactId: without.artifactId, pdf: true })).toMatchObject({
      error: expect.stringContaining("No PDF"),
    });

    const bin = path.join(root, "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "rsvg-convert"), "#!/bin/sh\necho %PDF-1.7\n");
    await chmod(path.join(bin, "rsvg-convert"), 0o755);
    const none = process.env.PATH;
    vi.stubEnv("PATH", bin);
    try {
      const first = await make({ title: "Paper", style: "Clean" });
      expect(first).toMatchObject({ name: "Paper.pptx", pdf: "Paper.pdf" });
      expect(await lastMessage()).toEqual(["Paper.pptx", "Paper.pdf"]);
      const { artifactId } = await make({ artifactId: first.artifactId });
      expect(await lastMessage()).toEqual(["Paper v2.pptx"]);
      const third = await make({ artifactId, pdf: true });
      expect(await lastMessage()).toEqual(["Paper v3.pptx", "Paper v3.pdf"]);
      const before = (await state()).files.length;
      expect(await makeDeck({ artifactId, pdf: true })).toEqual({
        ok: true,
        pdf: "Paper v2.pdf",
        newest: { artifactId: third.artifactId, name: "Paper v3.pptx" },
      });
      expect(await lastMessage()).toEqual(["Paper v2.pdf"]);
      expect((await state()).files).toHaveLength(before + 1);
      await make({ title: "Paper", style: "Clean" });
      expect(await lastMessage()).toEqual(["Paper 2.pptx", "Paper 2.pdf"]);
      const undrawn = expect.stringMatching(/^No PDF was sent: .* cannot draw ✅\./);
      const ticked = await makeDeck({
        title: "Ticked",
        style: "Clean",
        slides: [{ ...title, text: "Soil ✅" }],
      });
      expect(ticked).toMatchObject({ ok: true, pdf: undrawn });
      expect(await lastMessage()).toEqual(["Ticked.pptx"]);
      const { artifactId: tickedId } = ticked;
      expect(await makeDeck({ artifactId: tickedId, pdf: true })).toEqual({ error: undrawn });
      // A PDF someone else saved keeps its own history: the deck takes the next free name.
      await fixture(() =>
        prisma.artifact.create({
          data: {
            spaceId,
            userId,
            botId: run.botId,
            name: "Notes.pdf",
            mimeType: "application/pdf",
            size: 1,
            hash: "h",
            storageKey: "notes",
          },
        }),
      );
      await make({ title: "Notes", style: "Clean" });
      expect(await lastMessage()).toEqual(["Notes 2.pptx", "Notes 2.pdf"]);
    } finally {
      vi.stubEnv("PATH", none);
    }
  });

  it("changes a deck whose name a version of another deck also has", async () => {
    const make = (name: string) => makeDeck({ title: name, style: "Clean", slides });
    const [plan, other] = [await make("Roof"), await make("Roof v2")];
    await makeDeck({ artifactId: plan.artifactId, slides });
    await makeDeck({ artifactId: other.artifactId, slides });
    expect((await state()).files.slice(-2)).toMatchObject([
      { name: "Roof v2.pptx", version: 2, rootArtifactId: plan.artifactId },
      { name: "Roof v3.pptx", version: 2, rootArtifactId: other.artifactId },
    ]);
  });

  describe("in a chat with others", () => {
    const other = `${id}-other`;
    const refused = { error: "No chat file with that artifactId." };
    const change = (deck: { artifactId: string }, as: Parameters<typeof makeDeck>[1]) =>
      makeDeck({ artifactId: deck.artifactId, slides }, as);
    const saved = ({ artifactId }: { artifactId: string }) =>
      fixture(() => prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } }));
    const startRun = (thread: { groupId?: string; memberBotId?: string }, botId = run.botId) =>
      fixture(async () => {
        const memberUserId = thread.memberBotId ? other : undefined;
        const existing = thread.groupId
          ? await prisma.thread.findUnique({ where: { groupId: thread.groupId } })
          : null;
        const { id: threadId } =
          existing ??
          (await prisma.thread.create({ data: { spaceId, userId, memberUserId, ...thread } }));
        const task = await prisma.task.create({
          data: { spaceId, userId, botId, threadId, prompt: "Deck", status: "running" },
        });
        return prisma.run.create({
          data: {
            spaceId,
            userId,
            botId,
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
    const startGroup = async (name: string) => {
      const { id: groupId } = await fixture(() =>
        prisma.chatGroup.create({ data: { spaceId, userId, name } }),
      );
      return { groupId, inRun: await startRun({ groupId }) };
    };

    beforeAll(() =>
      fixture(() =>
        prisma.user.create({ data: { id: other, name: "Other", email: `${other}@rakazo.test` } }),
      ),
    );
    afterAll(() => fixture(() => prisma.user.delete({ where: { id: other } })));

    it("changes a deck someone else asked for in this chat, in its own history", async () => {
      const deck = await makeDeck({ title: "Shared", style: "Clean", slides });
      expect(await saved(await change(deck, { asUser: other }))).toMatchObject({
        name: "Shared v2.pptx",
        rootArtifactId: deck.artifactId,
      });
    });

    it("changes a deck a subagent made for this chat, and only from this chat", async () => {
      const helper = await fixture(async () => {
        const { id: sourceMessageId } = await prisma.message.create({
          data: { threadId: run.threadId, seq: 1_000_000, role: "user", blocks: [] },
        });
        const { id: threadId } = await prisma.thread.create({
          data: { spaceId, userId, helperBotId: run.botId },
        });
        const task = await prisma.task.create({
          data: { spaceId, userId, botId: run.botId, threadId, prompt: "Deck", status: "running" },
        });
        return prisma.run.create({
          data: {
            spaceId,
            userId,
            botId: run.botId,
            threadId,
            taskId: task.id,
            sourceMessageId,
            status: "running",
            trigger: BACKGROUND_HELPER_TRIGGER,
            leaseOwner: "worker-1",
            leaseFence: 1,
          },
          select: { id: true, spaceId: true, userId: true, threadId: true, botId: true },
        });
      });
      const asHelper = {
        inRun: helper,
        trigger: BACKGROUND_HELPER_TRIGGER,
        conversationThreadId: run.threadId,
      };
      // The user sees no samples in a subagent's own chat, so the bot shows them.
      expect(await makeDeck({ title: "Helped", slides }, asHelper)).toEqual({
        error: expect.stringContaining("so the bot shows the samples"),
      });
      expect(await fixture(() => prisma.artifact.count({ where: { runId: helper.id } }))).toBe(0);
      const deck = await makeDeck({ title: "Helped", style: "Clean", slides }, asHelper);
      expect(await change(deck, { ...(await startGroup("Away")), asUser: other })).toEqual(refused);
      const second = await change(deck, { asUser: other });
      expect(second.name).toBe("Helped v2.pptx");
      expect((await change(second, { ...asHelper, asUser: other })).name).toBe("Helped v3.pptx");
    });

    it("joins the history of a deck another bot of the group made", async () => {
      const group = await startGroup("Garden");
      const deck = await makeDeck({ title: "Beds", style: "Clean", slides }, group);
      const { id: botId } = await fixture(() =>
        prisma.bot.create({ data: { spaceId, userId, name: "Second", color: "ink" } }),
      );
      const inRun = await startRun({ groupId: group.groupId }, botId);
      const second = await change(deck, { ...group, inRun, asUser: other });
      expect(await saved(second)).toMatchObject({
        name: "Beds v2.pptx",
        version: 2,
        rootArtifactId: deck.artifactId,
      });
      expect(await saved(await change(second, group))).toMatchObject({
        name: "Beds v3.pptx",
        version: 3,
        rootArtifactId: deck.artifactId,
      });
    });

    it("keeps another person's decks from other chats out of reach", async () => {
      const [here, elsewhere] = [await startGroup("Here"), await startGroup("Elsewhere")];
      const memberChat = {
        inRun: await startRun({ memberBotId: run.botId }),
        asUser: other,
        privateMemberUserId: other,
      };
      const deck = { title: "Kept", style: "Clean", slides };
      const inGroup = await makeDeck(deck, elsewhere);
      const inOwnChat = await makeDeck(deck);
      const inMemberChat = await makeDeck(deck, memberChat);
      expect(await change(inGroup, { ...here, asUser: other })).toEqual(refused);
      expect(await change(inOwnChat, { ...here, asUser: other })).toEqual(refused);
      expect(await change(inMemberChat, here)).toEqual(refused);
      expect(await change(inMemberChat, { ...here, asUser: other })).toEqual(refused);
      expect(await change(inOwnChat, memberChat)).toEqual(refused);
    });

    it("saves a deck from another chat of the same person as a new file here", async () => {
      const deck = await makeDeck({ title: "Own", style: "Clean", slides });
      expect(await saved(await change(deck, await startGroup("Copy")))).toMatchObject({
        name: "Own.pptx",
        version: 1,
        rootArtifactId: null,
      });
    });
  });
});
