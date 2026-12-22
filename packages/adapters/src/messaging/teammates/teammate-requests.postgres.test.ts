import { randomUUID } from "node:crypto";
import type {
  MessagingInboundMessage,
  MessagingSendRequest,
  MessagingSurface,
} from "@rakazo/adapter-kit";
import { createDb, createThreadEvents, runAsSystem, storedMessageBlocks } from "@rakazo/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MessagingSendError } from "../chat-sdk-surface.js";
import { TEAMMATE_LIMITS } from "./teammate-limits.js";
import type { TeammateRequester } from "./teammate-requests.js";
import { TeammateRequests } from "./teammate-requests.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

postgres("messaging teammates (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb> | undefined;
  const prisma = () => {
    db ??= createDb(process.env.DATABASE_URL ?? "", { encryptContent: true });
    return db.prisma;
  };
  const fixture = <T>(fn: () => Promise<T>) => runAsSystem("test fixture", fn);
  afterAll(async () => {
    await db?.prisma.$disconnect();
    await db?.pool.end();
  });

  /** A person with their own bot and a connected workspace of four teammates. */
  async function seed() {
    const id = `teammates-test-${randomUUID()}`;
    const userId = `${id}-user`;
    const spaceId = `${id}-space`;
    const organizationId = `${id}-org`;
    const workspaceId = `T${randomUUID()}`;
    const requester = await fixture(async () => {
      await prisma().user.create({
        data: { id: userId, name: "Priya", email: `${id}@rakazo.test` },
      });
      await prisma().organization.create({
        data: { id: organizationId, name: "Teammates", slug: id, createdAt: new Date() },
      });
      await prisma().space.create({ data: { id: spaceId, organizationId, name: "Teammates" } });
      await prisma().member.create({
        data: { id: `${id}-member`, organizationId, userId, role: "owner", createdAt: new Date() },
      });
      await prisma().spaceMember.create({
        data: { id: `${id}-space-member`, spaceId, organizationId, userId, createdAt: new Date() },
      });
      const bot = await prisma().bot.create({
        data: {
          spaceId,
          userId,
          name: "Scout",
          color: "ink",
          thread: { create: { spaceId, userId } },
        },
        include: { thread: true },
      });
      await prisma().messagingInstallation.create({
        data: {
          provider: "slack",
          workspaceId,
          workspaceName: "Acme",
          spaceId,
          userId,
          botId: bot.id,
          ciphertext: "unused",
        },
      });
      return {
        userId,
        spaceId,
        botId: bot.id,
        threadId: bot.thread!.id,
        identityId: null,
      } satisfies TeammateRequester;
    });
    const member = (name: string) => ({ id: `${workspaceId}:${name}`, name });
    return {
      requester,
      workspaceId,
      sam: member("Sam"),
      lee: member("Lee"),
      kit: member("Kit"),
      ada: member("Ada"),
    };
  }

  function harness() {
    const sends: MessagingSendRequest[] = [];
    const failures = new Map<string, Error>();
    const messaging = {
      platforms: () => [{ provider: "slack", capabilities: { memberDirectory: true } }],
      listMembers: async () => ({
        members: ["Sam", "Lee", "Kit", "Ada"].map((name) => ({ id: name, name })),
        truncated: false,
      }),
      openDirectThread: async (_provider: string, address: string) => `dm:${address}`,
      sendToThread: async (request: MessagingSendRequest) => {
        const failure = [...failures].find(([name]) => request.threadId.endsWith(`:${name}`));
        if (failure) throw failure[1];
        sends.push(request);
        return { handle: `ts-${request.threadId}` };
      },
    } as unknown as MessagingSurface;
    const jobs = {
      enqueueIn: vi.fn(async () => undefined),
      cancelIn: vi.fn(async () => undefined),
    };
    const summarize = vi.fn(async () => "Sam says yes.");
    const service = new TeammateRequests({
      prisma: prisma(),
      messaging,
      jobs,
      events: createThreadEvents(prisma()),
      delivery: { recordIn: vi.fn(async () => [] as string[]), send: vi.fn(async () => undefined) },
      summarize,
    });
    return { service, sends, failures, jobs, summarize };
  }

  type Member = { id: string; name: string };
  const request = (...recipients: Member[]) => ({
    message: "Does Thursday work?",
    text: "From Priya, sent by Scout:\nDoes Thursday work?",
    recipients,
  });

  const answer = (
    workspaceId: string,
    from: Member,
    content: string,
    replyThreadId: string | null = `ts-dm:${from.id}`,
  ): MessagingInboundMessage => ({
    type: "message",
    provider: "slack",
    workspaceId,
    installationId: "installation",
    handle: randomUUID(),
    threadId: `dm:${from.id}`,
    replyThreadId,
    mediaUrl: null,
    isDirect: true,
    from: from.id,
    fromLabel: from.name,
    channelName: null,
    participants: [],
    content,
  });

  const rows = (requestId: string) =>
    fixture(() => prisma().teammateRequest.findMany({ where: { requestId } }));

  const summaries = async (threadId: string) =>
    (await fixture(() => prisma().message.findMany({ where: { threadId } }))).flatMap((message) =>
      storedMessageBlocks(message).filter((block) => block.kind === "teammate_replies"),
    );

  it("sends once, however often the same request runs", async () => {
    const { requester, sam, lee } = await seed();
    const { service, sends } = harness();
    const id = randomUUID();

    const first = await service.send(requester, id, request(sam, lee));
    const again = await service.send(requester, id, request(sam, lee));

    expect(first).toEqual({ sent: ["Sam", "Lee"], not_sent: [], unconfirmed: [] });
    expect(again.sent.sort()).toEqual(["Lee", "Sam"]);
    expect(sends).toHaveLength(2);
  });

  it("sends to the rest and says who was not messaged or not confirmed", async () => {
    const { requester, sam, lee, kit } = await seed();
    const { service, sends, failures } = harness();
    failures.set(
      "Lee",
      new MessagingSendError(new Error("no"), { permanent: true, retryAfterMs: null }),
    );
    failures.set("Kit", new Error("socket closed"));
    const id = randomUUID();

    const result = await service.send(requester, id, request(sam, lee, kit));

    expect(result).toEqual({
      sent: ["Sam"],
      not_sent: [{ name: "Lee", reason: "the chat app refused the message" }],
      unconfirmed: ["Kit"],
    });
    failures.clear();
    await service.send(requester, id, request(sam, lee, kit));
    expect(sends).toHaveLength(1);
  });

  it("refuses a teammate who has left, and a person who lost access", async () => {
    const { requester, workspaceId, sam } = await seed();
    const { service, sends } = harness();
    const gone = { id: `${workspaceId}:Gone`, name: "Gone" };

    const result = await service.send(requester, randomUUID(), request(sam, gone));
    expect(result.not_sent).toEqual([
      { name: "Gone", reason: "no longer a full member of the workspace" },
    ]);

    await fixture(() => prisma().spaceMember.deleteMany({ where: { userId: requester.userId } }));
    await expect(service.send(requester, randomUUID(), request(sam))).rejects.toThrow(
      "You can no longer message teammates",
    );
    expect(sends).toHaveLength(1);
  });

  it("holds the daily limit on one recipient, also for requests made together", async () => {
    const { requester, sam } = await seed();
    const { service, sends } = harness();
    const ask = () => service.send(requester, randomUUID(), request(sam));

    const together = await Promise.all([ask(), ask()]);
    expect(together.flatMap((result) => result.sent)).toEqual(["Sam"]);
    expect(together.flatMap((result) => result.not_sent)).toEqual([
      { name: "Sam", reason: "still has your earlier request open" },
    ]);

    for (let count = 1; count < TEAMMATE_LIMITS.receivedPerRecipientPerDay; count += 1) {
      await fixture(() =>
        prisma().teammateRequest.updateMany({
          where: { userId: requester.userId },
          data: { summarizedAt: new Date() },
        }),
      );
      await ask();
    }
    await fixture(() =>
      prisma().teammateRequest.updateMany({
        where: { userId: requester.userId },
        data: { summarizedAt: new Date() },
      }),
    );
    expect((await ask()).not_sent).toEqual([
      { name: "Sam", reason: "reached their daily limit of requests" },
    ]);
    expect(sends).toHaveLength(TEAMMATE_LIMITS.receivedPerRecipientPerDay);
  });

  it("takes only the recipient's reply in that thread, and summarizes once", async () => {
    const { requester, workspaceId, sam, lee } = await seed();
    const { service, summarize } = harness();
    const id = randomUUID();
    await service.send(requester, id, request(sam, lee));

    // Another person in Sam's thread, and Sam in another thread.
    expect(await service.reply(answer(workspaceId, lee, "no", `ts-dm:${sam.id}`))).toBe(false);
    expect(await service.reply(answer(workspaceId, sam, "no", "ts-other"))).toBe(false);
    expect(await service.reply(answer("T-other", sam, "no"))).toBe(false);

    expect(await service.reply(answer(workspaceId, sam, "Yes"))).toBe(true);
    expect(await summaries(requester.threadId)).toEqual([]);
    expect(await service.reply(answer(workspaceId, lee, "Friday"))).toBe(true);
    await Promise.allSettled([service.summarize(id), service.summarize(id)]);

    expect(summarize).toHaveBeenCalledOnce();
    expect(await summaries(requester.threadId)).toEqual([
      {
        kind: "teammate_replies",
        summary: "Sam says yes.",
        replies: expect.arrayContaining([
          { name: "Sam", state: "answered", text: "Yes" },
          { name: "Lee", state: "answered", text: "Friday" },
        ]),
      },
    ]);
  });

  it("summarizes at once when the last two answers arrive together", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { requester, workspaceId, sam, lee } = await seed();
      const { service, summarize } = harness();
      await service.send(requester, randomUUID(), request(sam, lee));

      await Promise.all([
        service.reply(answer(workspaceId, sam, "Yes")),
        service.reply(answer(workspaceId, lee, "No")),
      ]);

      expect(summarize).toHaveBeenCalledOnce();
      expect(await summaries(requester.threadId)).toHaveLength(1);
    }
  });

  it("holds the requester's daily limit across two workspaces at once", async () => {
    const { requester, sam } = await seed();
    const { service, sends } = harness();
    const other = `T${randomUUID()}`;
    await fixture(async () => {
      await prisma().messagingInstallation.create({
        data: {
          provider: "slack",
          workspaceId: other,
          workspaceName: "Other",
          spaceId: requester.spaceId,
          userId: requester.userId,
          botId: requester.botId,
          ciphertext: "unused",
        },
      });
      await prisma().teammateRequest.createMany({
        data: Array.from(
          { length: TEAMMATE_LIMITS.recipientsPerRequesterPerDay - 1 },
          (_, index) => ({
            requestId: randomUUID(),
            provider: "slack",
            workspaceId: other,
            recipient: `${other}:earlier-${index}`,
            recipientName: "Earlier",
            spaceId: requester.spaceId,
            userId: requester.userId,
            botId: requester.botId,
            threadId: requester.threadId,
            message: "Earlier",
            status: "sent",
            expiresAt: new Date(),
          }),
        ),
      });
    });

    await Promise.all([
      service.send(requester, randomUUID(), request(sam)),
      service.send(requester, randomUUID(), request({ id: `${other}:Sam`, name: "Sam" })),
    ]);

    expect(sends).toHaveLength(1);
  });

  it("summarizes at the deadline, names who did not answer and closes to late replies", async () => {
    const { requester, workspaceId, sam, lee } = await seed();
    const { service, sends, jobs } = harness();
    const id = randomUUID();
    await service.send(requester, id, request(sam, lee));
    expect(jobs.enqueueIn).toHaveBeenCalledOnce();
    await service.reply(answer(workspaceId, sam, "Yes"));

    await service.summarize(id);
    expect(await summaries(requester.threadId)).toEqual([]);

    await fixture(() =>
      prisma().teammateRequest.updateMany({
        where: { requestId: id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      }),
    );
    await service.summarize(id);
    await service.summarize(id);

    const [block, ...more] = await summaries(requester.threadId);
    expect(more).toEqual([]);
    expect(block?.replies).toContainEqual({ name: "Lee", state: "no_answer" });

    expect(await service.reply(answer(workspaceId, lee, "Too late"))).toBe(true);
    expect((await rows(id)).find((row) => row.recipientName === "Lee")?.reply).toBeNull();
    expect(sends.at(-1)?.body).toContain("has closed");
  });

  it("forwards the exact text of the replied-to message, or the latest answer", async () => {
    const { requester, sam } = await seed();
    const { service } = harness();
    const say = (seq: number, role: "bot" | "user", text: string, replyToMessageId?: string) =>
      fixture(() =>
        prisma().message.create({
          data: {
            threadId: requester.threadId,
            seq,
            role,
            replyToMessageId,
            blocks: [{ kind: "text", text }],
          },
        }),
      );
    const plan = await say(1, "bot", "The plan");
    await say(2, "bot", "A later answer");
    const ask = await say(3, "user", "Forward that to Sam", plan.id);
    const prepared = (forward: "quoted" | "latest") =>
      service.prepare(
        requester,
        { recipients: [sam.id], message: "FYI", forward },
        [],
        undefined,
        ask.id,
      );

    expect((await prepared("quoted")).args.text).toContain("Forwarded message:\nThe plan\n");
    expect((await prepared("latest")).args.text).toContain("Forwarded message:\nA later answer\n");
  });

  it("shares a reply only as approved, to a channel of this bot", async () => {
    const { requester, workspaceId, sam, lee } = await seed();
    const { service, sends } = harness();
    await service.send(requester, randomUUID(), request(sam, lee));
    await service.reply(answer(workspaceId, sam, "Yes"));
    await fixture(() =>
      prisma().externalConversation.create({
        data: {
          provider: "slack",
          workspaceId,
          externalKey: "i:C1",
          conversationId: "slack~i:C1:123.4",
          displayName: "#general",
          spaceId: requester.spaceId,
          botId: requester.botId,
          userId: requester.userId,
        },
      }),
    );
    const share = (input: Record<string, string>) => service.prepareShare(requester, input);
    await expect(share({ teammate: "Lee", channel: "general" })).rejects.toThrow("No recent reply");
    await expect(share({ teammate: "Sam", channel: "random" })).rejects.toThrow(
      "No single channel",
    );

    const prepared = await share({ teammate: "sam", channel: "General" });
    expect(prepared.summary.lines).toEqual([
      "Reply from: Sam, sent to you in a direct message",
      "To: #general",
      "",
      "Sam replied to Priya:\n> Yes",
    ]);
    const stranger = { ...requester, threadId: "another-chat" };
    await expect(service.share(stranger, prepared.args, "e1")).rejects.toThrow("no longer");
    await expect(
      service.share(requester, { ...prepared.args, text: "changed" }, "e2"),
    ).rejects.toThrow("no longer");
    const before = sends.length;
    expect(await service.share(requester, prepared.args, "e3")).toEqual({
      shared: true,
      channel: "general",
    });
    expect(sends.slice(before)).toEqual([
      {
        threadId: "slack~i:C1",
        body: prepared.args.text,
        idempotencyKey: "teammates-share:e3",
      },
    ]);
  });

  it("stops for good after STOP, in the thread or beside it", async () => {
    const { requester, workspaceId, sam, lee } = await seed();
    const { service } = harness();
    await service.send(requester, randomUUID(), request(sam, lee));

    expect(await service.reply(answer(workspaceId, sam, "STOP"))).toBe(true);
    expect(await service.reply(answer(workspaceId, lee, "stop", null))).toBe(true);

    const result = await service.send(requester, randomUUID(), request(sam, lee));
    expect(result.sent).toEqual([]);
    expect(result.not_sent).toEqual([
      { name: "Sam", reason: "replied STOP to these requests" },
      { name: "Lee", reason: "replied STOP to these requests" },
    ]);
  });
});
