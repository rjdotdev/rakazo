import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { MCP_APP_MIME_TYPE, SLIDE_SAMPLE_MIME_TYPE } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  clearThread,
  createDb,
  IsolationError,
  runAsTenant,
  withResolvedArtifactVersion,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
  /** Waits until the work is over, or until it waits for a row or a name someone else holds. */
  let settledOrWaiting: (work: Promise<unknown>) => Promise<void>;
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
    settledOrWaiting = async (work) => {
      let settled = false;
      const end = () => {
        settled = true;
      };
      work.then(end, end);
      await vi.waitUntil(async () => {
        const { rows } = await db.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        return settled || rows.length > 0;
      });
    };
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

  it("keeps later pages to the versions there were when the first was read", async () => {
    const group = await system.bot.createManyAndReturn({
      data: ["Lister", "Other"].map((name) => ({ spaceId, userId, name, color: "ink" })),
    });
    const [lister, other] = group.map(({ id }) => id) as [string, string];
    const save = (
      bot: string,
      name: string,
      createdAt: string,
      family?: { rootArtifactId: string; version: number },
    ) =>
      system.artifact.create({
        data: {
          ...{ spaceId, userId, botId: bot, name, mimeType: "text/plain", size: 1 },
          ...{ hash: name, storageKey: name, createdAt: new Date(createdAt), ...family },
        },
      });
    const older = await save(other, "Older.txt", "2026-01-01");
    await save(lister, "Second.txt", "2026-01-02");
    await save(lister, "First.txt", "2026-01-03");
    const page = (cursor?: string) =>
      runAsTenant(actor, () =>
        listSpaceArtifacts({ prisma }, actor, { botId: lister, limit: 1, cursor }),
      );
    const first = await page();
    await save(lister, "Older v2.txt", "2999-01-01", { rootArtifactId: older.id, version: 2 });
    const second = await page(first.nextCursor!);
    expect([...first.items, ...second.items].map(({ name }) => name)).toEqual([
      "First.txt",
      "Second.txt",
    ]);
    expect(second.nextCursor).toBeNull();
  });

  it("deletes a file only for who may change the bot of every version", async () => {
    const person = async (role: "owner" | "admin" | "member") => {
      const id = `${userId}-${role}`;
      await system.user.create({ data: { id, name: role, email: `${id}@rakazo.test` } });
      // Joins the organization's default Space too.
      await system.member.create({
        data: { id: `${id}-org`, organizationId, userId: id, role, createdAt: new Date() },
      });
      return { ...actor, userId: id, email: `${id}@rakazo.test` } satisfies Actor;
    };
    const [owner, admin, member] = [
      await person("owner"),
      await person("admin"),
      await person("member"),
    ];
    const bot = (name: string, limits: { access?: string; spaceRole?: string }) =>
      system.bot.create({ data: { spaceId, userId, name, color: "ink", ...limits } });
    const readOnly = await bot("Read only", { spaceRole: "user" });
    const hidden = await bot("Hidden", { access: "selected" });
    const edited = await bot("Edited", { access: "selected" });
    await system.botMember.createMany({
      data: [admin, member].map((as) => ({
        ...{ spaceId, botId: edited.id, userId: as.userId, role: "editor" },
      })),
    });
    let files = 0;
    const save = async (bots: (string | null)[], memberUserId?: string) => {
      let root: string | undefined;
      for (const [index, from] of bots.entries()) {
        files += 1;
        const name = `rule-${files}`;
        stored.add(name);
        const { id } = await system.artifact.create({
          data: {
            ...{ spaceId, userId, botId: from, name, mimeType: "text/plain", size: 1, hash: name },
            ...{ storageKey: name, version: index + 1, rootArtifactId: root, memberUserId },
          },
        });
        root ??= id;
      }
      return root!;
    };
    /** What deleting it came to, and how many versions are left. */
    const remove = async (as: Actor, id: string) => {
      const outcome = await runAsTenant(as, () =>
        deleteArtifactFamily({ prisma, artifacts }, as, { familyId: id }),
      ).then(
        () => "deleted",
        (error: { kind?: string; message: string }) => {
          if (error.kind === "FORBIDDEN")
            expect(error.message).toContain("a bot you cannot change");
          return error.kind ?? error.message;
        },
      );
      const family = { OR: [{ id }, { rootArtifactId: id }] };
      return [outcome, await system.artifact.count({ where: family })];
    };

    const refusals = [
      [botId, readOnly.id],
      [readOnly.id, botId],
      [botId, botId, hidden.id],
      [readOnly.id],
    ];
    for (const bots of refusals) {
      for (const as of [member, admin])
        expect(await remove(as, await save(bots))).toEqual(["FORBIDDEN", bots.length]);
      // The bots' creator and an owner of the space may change every bot.
      for (const as of [actor, owner])
        expect(await remove(as, await save(bots))).toEqual(["deleted", 0]);
    }
    for (const as of [member, admin, owner, actor])
      for (const bots of [[botId], [botId, edited.id, otherBotId], [null, botId]])
        expect(await remove(as, await save(bots))).toEqual(["deleted", 0]);

    // A member's private file is theirs, whatever the bot, and nobody else's.
    const own = await save([readOnly.id, readOnly.id], member.userId);
    for (const as of [admin, owner, actor])
      expect(await remove(as, own)).toEqual(["Resource not found", 2]);
    expect(await remove(member, own)).toEqual(["deleted", 0]);
  });

  it.each([
    { versions: 1, during: "check 1", outcome: "FORBIDDEN", left: [1, 2] },
    { versions: 2, during: "check 1", outcome: "FORBIDDEN", left: [1, 3] },
    { versions: 2, during: "check 2", outcome: "FORBIDDEN", left: [1, 2] },
    { versions: 2, during: "removal 1", outcome: "FORBIDDEN", left: [1, 3] },
    { versions: 1, during: "removal 1", outcome: "deleted", left: [1] },
  ])(
    "keeps a version another bot adds during $during of deleting $versions",
    async ({ versions, during, outcome, left }) => {
      const as = { ...actor, userId: `${userId}-racer-${versions}-${during.replace(" ", "-")}` };
      await system.user.create({
        data: { id: as.userId, name: "Racer", email: `${as.userId}@rakazo.test` },
      });
      await system.member.create({
        data: {
          ...{ id: `${as.userId}-org`, organizationId, userId: as.userId, role: "member" },
          createdAt: new Date(),
        },
      });
      const { id: readOnly } = await system.bot.create({
        data: { spaceId, userId, name: "Locked", color: "ink", spaceRole: "user" },
      });
      const name = `race-${versions}-${during}.txt`;
      const save = (bot: string, versionOf?: string) =>
        withResolvedArtifactVersion(system, { spaceId, botId: bot, name, versionOf }, (tx, next) =>
          tx.artifact.create({
            data: {
              ...{ spaceId, userId, botId: bot, name, mimeType: "text/plain", size: 1 },
              ...{ hash: name, storageKey: `${name}-${bot}`, ...next },
            },
          }),
        );
      const { id } = await save(botId);
      for (let version = 2; version <= versions; version += 1) await save(botId);

      let added: ReturnType<typeof save> | undefined;
      const steps = { check: 0, removal: 0 };
      const step = async (kind: keyof typeof steps) => {
        steps[kind] += 1;
        if (`${kind} ${steps[kind]}` !== during) return;
        added = save(readOnly, id);
        // Only the removal of the last version may hold others back: a store can take long.
        await (kind === "removal" && versions === 1 ? settledOrWaiting(added) : added);
      };
      const racing = prisma.$extends({
        query: {
          bot: {
            async findMany({ args, query }) {
              const bots = await query(args);
              await step("check");
              return bots;
            },
          },
        },
      }) as unknown as PrismaClient;
      const store = { remove: () => step("removal") } as unknown as ArtifactStore;
      const result = await runAsTenant(as, () =>
        deleteArtifactFamily({ prisma: racing, artifacts: store }, as, { familyId: id }),
      ).then(
        () => "deleted",
        (error: { kind?: string }) => error.kind,
      );
      await added;
      const rows = await system.artifact.findMany({ where: { name }, orderBy: { version: "asc" } });
      expect([result, rows.map((row) => row.version)]).toEqual([outcome, left]);
      expect(rows.at(-1)!.botId).toBe(readOnly);
    },
  );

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
