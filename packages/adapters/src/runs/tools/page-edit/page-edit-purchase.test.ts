import { turnPageEdit } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import {
  FakePaymentWallet,
  fakeJobs,
  fakePurchasePrisma,
} from "../../../payments/fake-purchases.js";
import { pollPurchase } from "../../../payments/purchase-poll.js";
import { executePurchaseTool } from "../../../payments/purchase-service.js";

vi.mock("../../../payments/payment-wallets.js", () => ({
  withPaymentWalletCredential: async (
    _deps: unknown,
    _actor: unknown,
    fn: (credential: { secret: string; refreshAt: null }) => Promise<unknown>,
  ) => fn({ secret: "credential", refreshAt: null }),
}));

it("limits the turn a decided purchase wakes to the comments that led to it", async () => {
  const where = { spaceId: "space-1", userId: "user-1" };
  const db = fakePurchasePrisma({ ...where, botId: "bot-1", threadId: "thread-1" });
  const wallet = new FakePaymentWallet();
  const { jobs } = fakeJobs();
  const deps = { prisma: db.prisma, secretStore: {} as never, jobs, paymentWallet: wallet };
  const operationId = "asking-run:request_purchase:0";
  await executePurchaseTool(
    deps,
    {
      ...where,
      operationId,
      traceId: operationId,
      botId: "bot-1",
      signal: new AbortController().signal,
    },
    { threadId: "thread-1" },
    "request_purchase",
    {
      merchantName: "Example Store",
      merchantUrl: "https://shop.example.test/checkout",
      amount: 1999,
      currency: "usd",
      reason: "Two boxes of printer paper for the office, as the user asked this morning. ".repeat(
        2,
      ),
    },
  );
  const id = `remote-${operationId}`;
  wallet.snapshots.set(id, { id, status: "approved" });
  await pollPurchase(deps, { purchaseId: db.purchases[0]!.id });

  const spots = [{ start: 0, end: 9, hash: "aaaaaaaa", text: "First" }];
  const comments = { kind: "page_edit", pageId: "page-1", version: 1, spots };
  const asking = { ...where, id: "asking-run", trigger: "user", delegatedFromRunId: null };
  const runs: Record<string, unknown>[] = [
    { ...asking, sourceMessage: { id: "message-1", blocks: [comments] } },
    ...db.runs,
  ];
  const find = (rows: readonly object[]) => async (query: { where: { id: string } }) =>
    rows.find((row) => (row as { id?: string }).id === query.where.id) ?? null;
  const client = {
    run: { findUnique: find(runs) },
    purchase: { findUnique: find(db.purchases) },
  } as unknown as Parameters<typeof turnPageEdit>[0];
  expect(await turnPageEdit(client, String(db.runs[0]!.id))).toEqual(comments);
});
