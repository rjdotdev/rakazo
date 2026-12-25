import { randomUUID } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import {
  createSecretStore,
  FakeSandboxProvider,
  relabelVaultItem,
  storeBotSecret,
} from "@rakazo/adapters";
import type { Actor, AskOrder, MessageBlock, OrderPick } from "@rakazo/contracts";
import { encodeCardSecret, encodeContactSecret } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  createThreadMessage,
  ORDER_CHANGED,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { handleRpcError } from "../rpc-errors.js";

const orderAnswer = (order: OrderPick) => JSON.stringify({ order });
const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("answering a payment card with another card or address", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let handler: RPCHandler<Record<string, unknown>>;
  let owner: Actor;
  let member: Actor;
  let botId: string;
  let threadId: string;
  const secrets = createSecretStore("test-only-encryption-key", {});

  beforeAll(() => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    const deps = {
      prisma,
      secrets,
      sandbox: new FakeSandboxProvider(),
      jobs: { enqueue: vi.fn(async () => undefined) },
      events: { ...createThreadEvents(prisma), notify: vi.fn(async () => undefined) },
      env: { agentRuntime: "scripted", defaultProvider: "fake", defaultModel: "fake-model" },
      dataDir: "/tmp/rakazo-order-answer-test",
    } as unknown as RouterDeps;
    handler = new RPCHandler(createRouter(deps), {
      clientInterceptors: [
        onError((error, { path, signal }) => handleRpcError(error, path, signal)),
      ],
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.pool.end();
  });

  const save = (name: string, type: "card" | "contact", plaintext: string) =>
    runAsTenant(owner, () =>
      storeBotSecret({
        prisma,
        secretStore: secrets,
        scope: { userId: owner.userId, spaceId: owner.spaceId },
        destination: { name, origin: "", auth: { type } },
        plaintext,
      }),
    );
  const card = (number: string, expYear = 2090) =>
    encodeCardSecret({ number, expMonth: 8, expYear, cvc: "7373" });

  beforeEach(async () => {
    const createdAt = new Date();
    const id = `order-${randomUUID()}`;
    const actors = ["owner", "member"].map((role) => ({
      userId: `${id}-${role}`,
      spaceId: id,
      email: `${id}-${role}@example.test`,
      isDeploymentOwner: false,
    }));
    [owner, member] = actors as [Actor, Actor];
    for (const { userId, email } of actors)
      await system.user.create({
        data: { id: userId, name: "Person", email, emailVerified: true },
      });
    await system.organization.create({ data: { id, name: "Home", slug: id, createdAt } });
    await system.space.create({
      data: { id, organizationId: id, name: "Home", createdByUserId: owner.userId },
    });
    for (const { userId } of actors) {
      const role = userId === owner.userId ? "owner" : "member";
      await system.member.create({
        data: { id: `m-${userId}`, organizationId: id, userId, role, createdAt },
      });
      await system.spaceMember.create({
        data: { id: `s-${userId}`, spaceId: id, organizationId: id, userId, role, createdAt },
      });
    }
    const bot = await system.bot.create({
      data: {
        spaceId: id,
        userId: owner.userId,
        name: "Shopper",
        color: "test",
        thread: { create: { spaceId: id, userId: owner.userId } },
      },
      include: { thread: true },
    });
    botId = bot.id;
    threadId = bot.thread!.id;
    await save("visa", "card", card("4242424242424242"));
    request.cardApproval.savedAt = await savedAt("visa");
    await save("amex", "card", card("378282246310005"));
    await save("old_card", "card", card("5555555555554444", 2020));
    await save(
      "no_code",
      "card",
      encodeCardSecret({ number: "4000056655665556", expMonth: 8, expYear: 2090 }),
    );
    await save("home", "contact", encodeContactSecret({ name: "Sam", line1: "1 First Street" }));
    await save("office", "contact", encodeContactSecret({ name: "Sam", line1: "9 Work Road" }));
    await save("phone_only", "contact", encodeContactSecret({ name: "Sam", phone: "5550100" }));
  });

  afterEach(async () => {
    await system.organization.deleteMany({ where: { id: owner.spaceId } });
    await system.user.deleteMany({ where: { id: { in: [owner.userId, member.userId] } } });
  });

  async function call(actor: Actor, path: string, input: unknown) {
    const { response } = await handler.handle(
      new Request(`http://127.0.0.1/rpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    return { status: response!.status, body: await response!.text() };
  }

  const savedAt = async (name: string) =>
    (
      await system.vaultCredential.findFirstOrThrow({ where: { userId: owner.userId, name } })
    ).updatedAt.toISOString();

  const request = {
    actions: [
      { kind: "fill_card", ref: "e1", card: "visa", site: "https://shop.example.test" },
      { kind: "click", ref: "e2" },
    ],
    cardApproval: {
      card: "visa",
      site: "https://shop.example.test",
      title: "Visa ·· 4242",
      savedAt: "2026-12-01T00:00:00.000Z",
    },
    purchaseApproval: { steps: [1], site: "shop.example.test", label: "Pay", amount: "$20.00" },
  };

  const home: Partial<AskOrder> = { shipTo: { name: "home", title: "Home", onPage: true } };

  async function waitingCard(asked: { actions: object[] } = request, address = home) {
    const ids = { spaceId: owner.spaceId, userId: owner.userId, botId, threadId };
    const task = await system.task.create({
      data: { ...ids, prompt: "Buy it", status: "waiting_input" },
    });
    const run = await system.run.create({
      data: { ...ids, taskId: task.id, status: "waiting_input", trigger: "user" },
    });
    const effectId = randomUUID();
    await system.externalEffect.create({
      data: {
        id: effectId,
        spaceId: owner.spaceId,
        runId: run.id,
        idempotencyKey: effectId,
        kind: "browser_act",
        status: "intended",
        request: { ...request, ...asked },
      },
    });
    const block: MessageBlock = {
      kind: "ask",
      text: "Pay with Visa ·· 4242 on shop.example.test?",
      status: "pending",
      approvalEffectId: effectId,
      receipt: { items: [], amount: "$20.00", amountSource: "page" },
      order: {
        botId,
        site: "shop.example.test",
        card: { name: "visa", title: "Visa ·· 4242" },
        ...address,
      },
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    };
    const message = await createThreadMessage(system, {
      threadId,
      botId,
      runId: run.id,
      role: "bot",
      blocks: [block],
    });
    return {
      answer: (answer: string, actor = owner) =>
        call(actor, "threads/answer", {
          botId,
          runId: run.id,
          messageId: message.id,
          approvalEffectId: effectId,
          answer,
        }),
      effect: () => system.externalEffect.findUniqueOrThrow({ where: { id: effectId } }),
      block: async () =>
        (
          (await system.message.findUniqueOrThrow({ where: { id: message.id } }))
            .blocks as MessageBlock[]
        )[0],
      runStatus: async () => (await system.run.findUniqueOrThrow({ where: { id: run.id } })).status,
    };
  }

  const expectWaiting = async (waiting: Awaited<ReturnType<typeof waitingCard>>) => {
    expect(await waiting.effect()).toMatchObject({ status: "intended", request, result: null });
    expect(await waiting.block()).toMatchObject({ status: "pending" });
    expect(await waiting.runStatus()).toBe("waiting_input");
  };

  it("pays the same request with the picked card", async () => {
    const waiting = await waitingCard();
    const saved = await savedAt("amex");
    const picked = orderAnswer({ card: { name: "amex", savedAt: saved } });
    expect(await waiting.answer(picked)).toMatchObject({ status: 200 });
    const [fill, click] = request.actions;
    expect(await waiting.effect()).toMatchObject({
      status: "approved",
      request: {
        actions: [{ ...fill, card: "amex" }, click],
        cardApproval: {
          card: "amex",
          site: "https://shop.example.test",
          title: "Amex ·· 0005",
          savedAt: saved,
          picked: true,
        },
        purchaseApproval: request.purchaseApproval,
      },
    });
    expect(await waiting.block()).toMatchObject({
      status: "answered",
      answer: "allow",
      text: "Pay with Amex ·· 0005 on shop.example.test?",
      order: { card: { name: "amex", title: "Amex ·· 0005" }, shipTo: { name: "home" } },
    });
  });

  it.each([
    ["is not saved", "missing"],
    ["is a contact", "office"],
    ["has expired", "old_card"],
  ])("refuses a picked card that %s", async (_why, name) => {
    const waiting = await waitingCard();
    const saved = name === "missing" ? new Date().toISOString() : await savedAt(name);
    const picked = orderAnswer({ card: { name, savedAt: saved } });
    expect(await waiting.answer(picked)).toMatchObject({ status: 400 });
    await expectWaiting(waiting);
  });

  it("refuses a picked card without the code this checkout types, and takes it where none is", async () => {
    const [fill, click] = request.actions;
    const actions = [
      { ...fill, field: "number" },
      { ...fill, field: "cvc" },
      { ...fill, field: "postal_code" },
      click!,
    ];
    const waiting = await waitingCard({ actions });
    const picked = orderAnswer({ card: { name: "no_code", savedAt: await savedAt("no_code") } });
    expect(await waiting.answer(picked)).toMatchObject({
      status: 400,
      body: expect.stringContaining("no security code or billing postal code"),
    });
    expect(await waiting.effect()).toMatchObject({ status: "intended", result: null });
    expect(await waiting.block()).toMatchObject({ status: "pending" });
    expect(await waiting.runStatus()).toBe("waiting_input");

    const plain = await waitingCard({ actions: [actions[0]!, click!] });
    expect(await plain.answer(picked)).toMatchObject({ status: 200 });
    expect(await plain.effect()).toMatchObject({
      status: "approved",
      request: { cardApproval: { card: "no_code" } },
    });
  });

  it("refuses a picked card its owner keeps from this bot", async () => {
    const waiting = await waitingCard();
    await runAsTenant(owner, () => relabelVaultItem(prisma, owner, "amex", { policy: "off" }));
    const picked = orderAnswer({ card: { name: "amex", savedAt: await savedAt("amex") } });
    expect(await waiting.answer(picked)).toMatchObject({ status: 400 });
    await expectWaiting(waiting);
  });

  it.each(["changed", "removed"])("refuses a card %s while the question waits", async (how) => {
    const waiting = await waitingCard();
    const picked = orderAnswer({ card: { name: "amex", savedAt: await savedAt("amex") } });
    if (how === "changed") await save("amex", "card", card("371449635398431"));
    else await system.vaultCredential.deleteMany({ where: { userId: owner.userId, name: "amex" } });
    expect(await waiting.answer(picked)).toMatchObject({ status: 400 });
    await expectWaiting(waiting);
  });

  it.each(["changed", "removed"])("never pays with the named card once it was %s", async (how) => {
    const waiting = await waitingCard();
    if (how === "changed") await save("visa", "card", card("4000056655665556"));
    else await system.vaultCredential.deleteMany({ where: { userId: owner.userId, name: "visa" } });
    expect(await waiting.answer("allow")).toMatchObject({
      status: 400,
      body: expect.stringContaining(how === "changed" ? "was changed" : "can't be used here"),
    });
    await expectWaiting(waiting);
    if (how === "removed") {
      expect(await waiting.answer("deny")).toMatchObject({ status: 200 });
      return;
    }
    // The person saw the card as it is now: the same card again, not another one picked.
    const seen = orderAnswer({ card: { name: "visa", savedAt: await savedAt("visa") } });
    expect(await waiting.answer(seen)).toMatchObject({ status: 200 });
    const { request: paid } = await waiting.effect();
    expect(paid).toMatchObject({ cardApproval: { card: "visa", title: "Visa ·· 5556" } });
    expect(paid).not.toHaveProperty("cardApproval.picked");
  });

  it("refuses another address's order for good, so its old total is never paid", async () => {
    const waiting = await waitingCard();
    const moved = orderAnswer({
      shipTo: "office",
      card: { name: "amex", savedAt: await savedAt("amex") },
    });
    expect(await waiting.answer(moved)).toMatchObject({ status: 200 });
    expect(await waiting.answer("allow")).toMatchObject({ status: 409 });
    expect(await waiting.effect()).toMatchObject({
      status: "denied",
      request,
      result: { code: ORDER_CHANGED, error: expect.stringMatching(/office.*amex/s) },
    });
    expect(await waiting.block()).toMatchObject({
      status: "answered",
      answer: "deny",
      order: { changed: true, card: { name: "amex" } },
    });
    // Nothing is known yet about the new address on the page.
    const block = await waiting.block();
    expect(block?.kind === "ask" && block.order?.shipTo).toEqual({
      name: "office",
      title: "Sam",
    });
  });

  it("never pays when an address is picked where the bot named none", async () => {
    const office = orderAnswer({ shipTo: "office" });
    const waiting = await waitingCard(request, { shipToUnnamed: true });
    expect(await waiting.answer(office)).toMatchObject({ status: 200 });
    expect(await waiting.effect()).toMatchObject({
      status: "denied",
      request,
      result: { code: ORDER_CHANGED, error: expect.stringContaining("office") },
    });
    expect(await waiting.block()).toMatchObject({
      answer: "deny",
      order: { changed: true, shipTo: { name: "office", title: "Sam" } },
    });
    // A card without the row offers no such choice.
    const silent = await waitingCard(request, {});
    expect((await silent.answer(office)).status).toBeGreaterThanOrEqual(400);
    await expectWaiting(silent);
  });

  it("takes an empty choice for no answer", async () => {
    const waiting = await waitingCard();
    expect((await waiting.answer('{"order":{}}')).status).toBeGreaterThanOrEqual(400);
    await expectWaiting(waiting);
  });

  it("refuses a contact without an address", async () => {
    const waiting = await waitingCard();
    expect(await waiting.answer(orderAnswer({ shipTo: "phone_only" }))).toMatchObject({
      status: 400,
    });
    await expectWaiting(waiting);
  });

  it("takes one of two taps at once", async () => {
    const waiting = await waitingCard();
    const picked = orderAnswer({ card: { name: "amex", savedAt: await savedAt("amex") } });
    const taps = await Promise.all([waiting.answer(picked), waiting.answer("allow")]);
    expect(taps.map((tap) => tap.status).sort()).toEqual([200, 409]);
    const paid = taps[0]!.status === 200 ? "amex" : "visa";
    expect(await waiting.effect()).toMatchObject({
      status: "approved",
      request: { actions: [{ card: paid }, {}], cardApproval: { card: paid } },
    });
  });

  it("pays as asked for an older app, which answers without a choice", async () => {
    const waiting = await waitingCard();
    expect(await waiting.answer("allow")).toMatchObject({ status: 200 });
    expect(await waiting.effect()).toMatchObject({ status: "approved", request });
  });

  it("shows another member none of the owner's other items and takes no answer from them", async () => {
    const waiting = await waitingCard();
    const picked = orderAnswer({ card: { name: "amex", savedAt: await savedAt("amex") } });
    for (const answer of [picked, orderAnswer({ shipTo: "office" }), "allow"])
      expect((await waiting.answer(answer, member)).status).toBeGreaterThanOrEqual(400);
    await expectWaiting(waiting);

    const own = await call(owner, "vault/list", {});
    expect(own.body).toContain("amex");
    expect(own.body).toContain("9 Work Road");
    const read = [
      await call(member, "threads/get", { botId }),
      await call(member, "vault/list", {}),
    ];
    expect(read.map(({ status }) => status)).toEqual([200, 200]);
    // The member does read the card itself.
    expect(read[0]!.body).toContain("Pay with Visa");
    for (const { body } of read)
      for (const secret of ["amex", "0005", "old_card", "office", "Work Road", "First Street"])
        expect(body).not.toContain(secret);
  });
});
