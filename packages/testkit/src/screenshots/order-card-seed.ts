import { randomUUID } from "node:crypto";
import { EncryptedSecretStore } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { createThreadMessage } from "@rakazo/db";
import { buildApprovalAskBlock } from "../../../adapters/src/approvals/approval-ask.js";
import type { ToolRequest } from "../../../adapters/src/runs/tools/run-tool-request.js";
import { prepareToolRequest } from "../../../adapters/src/runs/tools/run-tool-request.js";

type Rpc = <T>(procedure: string, body: unknown) => Promise<T>;

const SHOP = "shop.example.test";
const LONG_CARD = "Household groceries and school supplies card for the whole family";
const LONG_CONTACT = "Grandmother's summer cottage by the lake, second entrance on the left";

const CARDS = [
  { name: "everyday", title: "Everyday", number: "4242424242424242", cvc: "737" },
  { name: "spare", title: "Spare", number: "5555555555554444", cvc: "737" },
  { name: "long_card", title: LONG_CARD, number: "378282246310005", cvc: "7373" },
  { name: "no_code", title: "No code saved", number: "4000056655665556" },
];
const CONTACTS = [
  { name: "home", title: "Home", line1: "1 First Street" },
  { name: "office", title: "Office", line1: "9 Work Road" },
  { name: "long_contact", title: LONG_CONTACT, line1: "12345 North Lakeshore Boulevard West" },
];

const GROCERIES = [
  { name: "Bananas × 6", amount: "$3.00" },
  { name: "Oat milk", amount: "$4.20" },
  { name: "Delivery", amount: "$5.00" },
];
const TWELVE_LINES = [
  ...GROCERIES,
  { name: "Whole wheat sourdough bread, sliced, 800 g", amount: "$6.50" },
  ...["Eggs", "Tomatoes", "Basil", "Olive oil", "Pasta", "Coffee", "Dish soap", "Tax"].map(
    (name, index) => ({ name, amount: `$${index + 2}.10` }),
  ),
];

/** What the bot asked for on each card, and what the page browser found on its page. */
type Order = {
  card?: string;
  shipTo?: string;
  addressShown?: boolean;
  items?: { name: string; amount: string }[];
};
const ORDERS = {
  waiting: { shipTo: "home", addressShown: true },
  another_card: { shipTo: "home", addressShown: true },
  update_order: { shipTo: "home", addressShown: true },
  cancelled: { shipTo: "home", addressShown: true },
  long_names: { card: "long_card", shipTo: "long_contact", addressShown: true },
  one_choice: { card: "long_card", shipTo: "long_contact", addressShown: true },
  address_warning: { shipTo: "home", addressShown: false },
  no_contact: { addressShown: true },
  twelve_lines: { shipTo: "home", addressShown: true, items: TWELVE_LINES },
  missing_field: { shipTo: "home", addressShown: true },
  dark: { shipTo: "home", addressShown: false },
} satisfies Record<string, Order>;

/**
 * One bot with one waiting payment card for each order, and the made-up Vault they pay from. The real
 * request check builds each card from what a stand-in page browser says, and answers take the real way.
 */
export async function seedOrderCards(prisma: PrismaClient, rpc: Rpc) {
  const botIds: Record<string, string> = {};
  for (const key of Object.keys(ORDERS)) {
    const bot = await rpc<{ id: string }>("bots/create", {
      name: `Order ${key.replaceAll("_", " ")}`,
      title: "Shopping",
      description: "Orders groceries.",
      instructions: "Order groceries.",
      notifyOnFinish: false,
    });
    botIds[key] = bot.id;
  }
  const items = [
    ...CARDS.map(({ name, title, ...card }) => ({
      name,
      title,
      type: "card",
      value: { ...card, expMonth: 8, expYear: 2090 },
    })),
    ...CONTACTS.map(({ name, title, line1 }) => ({
      name,
      title,
      type: "contact",
      value: { name: "Sam Example", line1 },
    })),
  ];
  const { one_choice: _, ...others } = botIds;
  for (const { name, title, type, value } of items)
    await rpc("vault/put", {
      destination: { name, origin: "", auth: { type } },
      title,
      value: JSON.stringify(value),
      // Only the long names may be used by every bot, so one card has a single choice in each row.
      ...(!name.startsWith("long_") && { allBots: false, botIds: Object.values(others) }),
    });
  for (const [key, order] of Object.entries(ORDERS))
    await seedOrderCard(prisma, botIds[key]!, order);
  return botIds;
}

async function seedOrderCard(prisma: PrismaClient, botId: string, order: Order) {
  const thread = await prisma.thread.findUniqueOrThrow({ where: { botId } });
  const ids = {
    spaceId: thread.spaceId,
    userId: thread.userId,
    botId,
    threadId: thread.id,
  };
  await createThreadMessage(prisma, {
    threadId: thread.id,
    role: "user",
    blocks: [{ kind: "text", text: "Please order the groceries." }],
  });
  const task = await prisma.task.create({
    data: { ...ids, prompt: "Please order the groceries.", status: "waiting_input" },
  });
  const run = await prisma.run.create({
    data: { ...ids, taskId: task.id, status: "waiting_input", trigger: "user" },
  });
  const request = await payingRequest(prisma, { ...ids, id: run.id }, order);
  const effectId = randomUUID();
  await prisma.externalEffect.create({
    data: {
      id: effectId,
      spaceId: thread.spaceId,
      runId: run.id,
      idempotencyKey: effectId,
      kind: request.name,
      status: "intended",
      request: JSON.parse(JSON.stringify(request.effectRequest)),
    },
  });
  await createThreadMessage(prisma, {
    threadId: thread.id,
    role: "bot",
    botId,
    runId: run.id,
    blocks: [
      buildApprovalAskBlock(effectId, request.name, request.args, [], {
        summary: request.fleetSummary,
      }),
    ],
  });
}

/** The call that pays, checked as a run checks it, with a stand-in for the page browser. */
async function payingRequest(
  prisma: PrismaClient,
  run: { id: string; spaceId: string; userId: string; botId: string; threadId: string },
  { card = "everyday", shipTo, addressShown, items = GROCERIES }: Order,
) {
  const fields = ["number", "expiry", "cvc"];
  const args = {
    actions: [
      ...fields.map((field) => ({ kind: "fill_card", card, site: `https://${SHOP}`, field })),
      { kind: "click", ref: "e9" },
    ],
    ...(shipTo && { shipTo }),
  };
  const purchase = {
    steps: [fields.length],
    site: SHOP,
    label: "Place order",
    amount: "$84.20",
    amountSource: "page",
    items,
    addressShown,
  };
  const ctx = {
    deps: { prisma, secretStore: new EncryptedSecretStore(process.env.ENCRYPTION_KEY!) },
    run: { ...run, trigger: "user" },
    runId: run.id,
    bot: { id: run.botId },
    source: { ownerStartedRun: true },
    providers: { browser: { purchaseCheck: async () => ({ purchase }) } },
    computer: { pageBrowserAllowed: true, heldForTakeover: false, get: async () => ({}) },
    state: { walletHosts: new Set<string>(), effects: {} },
    context: { signal: new AbortController().signal },
    secrets: [],
  } as unknown as Parameters<typeof prepareToolRequest>[0];
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const request = {
    name: "browser_act",
    args,
    executionId,
    connectorCall: { tool: "browser_act", args, executionId, route: undefined },
  } as unknown as ToolRequest;
  const refused = await prepareToolRequest(ctx, request);
  if (refused || !request.fleetSummary?.order)
    throw new Error(`No payment card was built: ${JSON.stringify(refused)}`);
  return request;
}
