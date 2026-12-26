import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { MCP_APP_MIME_TYPE, SLIDE_SAMPLE_MIME_TYPE } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, clearThread, createDb, IsolationError, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createOwnedArtifact,
  deleteArtifactFamily,
  findClientArtifact,
  listSpaceArtifacts,
} from "./artifacts.js";
import { querySpaceSearch } from "./search.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("artifact upload nonce (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const userId = `artifact-nonce-user-${suffix}`;
  const organizationId = `artifact-nonce-org-${suffix}`;
  const spaceId = `artifact-nonce-space-${suffix}`;
  const actor: Actor = {
    userId,
    spaceId,
    email: `${userId}@rakazo.test`,
    isDeploymentOwner: false,
  };
  const stored = new Set<string>();
  let puts = 0;
  const artifacts = {
    async put() {
      puts += 1;
      const id = `blob-${puts}`;
      stored.add(id);
      return { id };
    },
    async remove(id: string) {
      stored.delete(id);
    },
  } as unknown as ArtifactStore;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let botId: string;
  let otherBotId: string;
  const upload = (clientNonce: string | undefined, target: { botId: string; groupId?: string }) =>
    runAsTenant(actor, () =>
      createOwnedArtifact({ prisma, artifacts }, actor, {
        ...target,
        name: "notes.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("hello").toString("base64"),
        clientNonce,
      }),
    );

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await db.prisma.$disconnect();
      await db.pool.end();
    };
    await system.user.create({
      data: { id: userId, name: userId, email: `${userId}@rakazo.test`, emailVerified: false },
    });
    await system.organization.create({
      data: { id: organizationId, name: "Nonce Org", slug: organizationId, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: spaceId, organizationId, name: "General", isDefault: true },
    });
    botId = (await system.bot.create({ data: { spaceId, userId, name: "Chief", color: "blue" } }))
      .id;
    otherBotId = (
      await system.bot.create({ data: { spaceId, userId, name: "Scout", color: "green" } })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await system.organization.deleteMany({ where: { id: organizationId } });
    await system.user.deleteMany({ where: { id: userId } });
    await close();
  });

  it("returns the artifact a retried upload already created", async () => {
    const first = await upload("send-1:0", { botId });
    const retry = await upload("send-1:0", { botId });
    expect(retry).toEqual(first);
    expect(await system.artifact.count({ where: { spaceId, clientNonce: "send-1:0" } })).toBe(1);
    expect(stored.size).toBe(1);
  });

  it("creates one artifact when two retries of an upload race", async () => {
    const [a, b] = await Promise.all([
      upload("send-2:0", { botId }),
      upload("send-2:0", { botId }),
    ]);
    expect(a.id).toBe(b.id);
    expect(await system.artifact.count({ where: { spaceId, clientNonce: "send-2:0" } })).toBe(1);
    expect(stored.size).toBe(2);
  });

  it("replays one artifact when retries of a group upload race under different member bots", async () => {
    const group = await system.chatGroup.create({ data: { spaceId, userId, name: "Race" } });
    const uploads = await Promise.all(
      [botId, otherBotId, botId, otherBotId].map((member) =>
        upload("send-5:0", { botId: member, groupId: group.id }),
      ),
    );
    expect(new Set(uploads.map((artifact) => artifact.id)).size).toBe(1);
    expect(await system.artifact.count({ where: { spaceId, clientNonce: "send-5:0" } })).toBe(1);
  });

  it("keeps an MCP app's document out of the artifact list", async () => {
    await upload("send-6:0", { botId });
    await system.artifact.create({
      data: {
        spaceId,
        userId,
        botId,
        name: "Forecast app.html",
        mimeType: MCP_APP_MIME_TYPE,
        size: 5,
        hash: "app-hash",
        storageKey: "blob-app",
      },
    });
    const listed = await runAsTenant(actor, () => listSpaceArtifacts({ prisma }, actor, { botId }));
    expect(new Set(listed.items.map((item) => item.name))).toEqual(new Set(["notes.txt"]));

    // A file that happens to share the app document's name starts its own history.
    const sameName = await runAsTenant(actor, () =>
      createOwnedArtifact({ prisma, artifacts }, actor, {
        botId,
        name: "Forecast app.html",
        mimeType: "text/html",
        contentBase64: Buffer.from("<p>mine</p>").toString("base64"),
      }),
    );
    expect(sameName.version).toBe(1);
  });

  it("lists a file two bots changed with all its versions, as deleting it removes them all", async () => {
    const save = (
      bot: string,
      name: string,
      family?: { rootArtifactId: string; version: number },
    ) =>
      system.artifact.create({
        data: {
          ...{ spaceId, userId, botId: bot, name, mimeType: "text/plain", size: 1 },
          ...{ hash: name, storageKey: name, ...family },
        },
      });
    const first = await save(botId, "Shared.txt");
    await save(otherBotId, "Shared v2.txt", { rootArtifactId: first.id, version: 2 });
    for (const bot of [botId, otherBotId]) {
      const { items } = await runAsTenant(actor, () =>
        listSpaceArtifacts({ prisma }, actor, { botId: bot }),
      );
      expect(items.filter(({ id }) => id === first.id)).toMatchObject([
        { name: "Shared v2.txt", version: 2, versionCount: 2 },
      ]);
    }
  });

  it("deletes nothing of a file with a version from a bot the person cannot see", async () => {
    const memberId = `${userId}-member`;
    const member: Actor = { ...actor, userId: memberId, email: `${memberId}@rakazo.test` };
    await system.user.create({ data: { id: memberId, name: "Member", email: member.email } });
    const hidden = await system.bot.create({
      data: { spaceId, userId, name: "Hidden", color: "ink", access: "selected" },
    });
    const files = { spaceId, userId, mimeType: "text/plain", size: 1, hash: "h" };
    const first = await system.artifact.create({
      data: { ...files, botId, name: "Club.txt", storageKey: "club" },
    });
    const later = { rootArtifactId: first.id, version: 3 };
    await system.artifact.createMany({
      data: [
        { ...files, ...later, version: 2, botId, name: "Club v2.txt", storageKey: "club-2" },
        { ...files, ...later, botId: hidden.id, name: "Club v3.txt", storageKey: "club-3" },
      ],
    });
    for (const key of ["club", "club-2", "club-3"]) stored.add(key);
    const family = { OR: [{ id: first.id }, { rootArtifactId: first.id }] };
    const remove = (as: Actor) =>
      runAsTenant(as, () =>
        deleteArtifactFamily({ prisma, artifacts }, as, { familyId: first.id }),
      );

    await expect(remove(member)).rejects.toMatchObject({
      kind: "FORBIDDEN",
      message: expect.stringContaining("a bot you cannot see"),
    });
    expect(await system.artifact.count({ where: family })).toBe(3);
    expect(stored).toContain("club-2");
    await expect(remove(actor)).resolves.toEqual({ ok: true });
    expect(await system.artifact.count({ where: family })).toBe(0);
    await system.user.delete({ where: { id: memberId } });
  });

  it("opens a slide sample from its chat only, and removes it with the chat", async () => {
    const owner = { spaceId, userId, botId };
    const { id: threadId } = await system.thread.create({ data: owner });
    const task = await system.task.create({
      data: { ...owner, threadId, prompt: "Deck", status: "completed" },
    });
    const { id: runId } = await system.run.create({
      data: { ...owner, threadId, taskId: task.id, status: "completed", trigger: "user_message" },
    });
    await system.message.create({ data: { threadId, runId, seq: 0, role: "bot", blocks: [] } });
    const save = (name: string, mimeType: string) =>
      system.artifact.create({
        data: { ...owner, runId, name, mimeType, size: 1, hash: name, storageKey: name },
      });
    const sample = await save("Slide sample Clean.png", SLIDE_SAMPLE_MIME_TYPE);
    await save("Slide sample notes.txt", "text/plain");

    const names = await runAsTenant(actor, async () => {
      const opened = await findClientArtifact(prisma, actor, { artifactId: sample.id, botId });
      expect(opened.name).toBe("Slide sample Clean.png");
      const listed = await listSpaceArtifacts({ prisma }, actor, { botId });
      const found = await querySpaceSearch(prisma, actor, "Slide sample");
      return JSON.stringify([listed.items, found]);
    });
    expect(names).toContain("Slide sample notes.txt");
    expect(names).not.toContain("Slide sample Clean.png");

    const { removedStorageKeys } = await clearThread(system, { spaceId, threadId, botId });
    expect(removedStorageKeys).toEqual(["Slide sample Clean.png"]);
    expect(await system.artifact.count({ where: { id: sample.id } })).toBe(0);
  });

  it("refuses a nonce reused for another chat", async () => {
    await upload("send-3:0", { botId });
    await expect(upload("send-3:0", { botId: otherBotId })).rejects.toBeInstanceOf(IsolationError);
  });
});
