import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installAuditEventStore } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { answerRunInput, pauseRunForInput } from "../threads/thread-ask.js";
import { recordApprovalAskedInTransaction } from "./approval-audit.js";
import { cancelRunsInTransaction } from "./cancel-runs.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("approval guardrail audit (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let provisioned = false;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
  const address = `+1555${Math.floor(Math.random() * 9_000_000 + 1_000_000)}`;

  const asOwner = <T>(work: () => Promise<T>) => runAsTenant({ spaceId, userId }, work);

  /** A run that asked its owner to approve sending an email, as the tool gate does. */
  async function askToSendEmail() {
    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "email the landlord", status: "running" },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        taskId: task.id,
        userId,
        status: "running",
        trigger: "user",
        startedAt: new Date(),
        leaseOwner: "worker-1",
        leaseFence: 1,
      },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 1, status: "running" },
    });
    const effect = await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "send_email",
        idempotencyKey: randomUUID(),
        status: "intended",
        request: { to: "landlord@example.com", body: "The boiler is broken again." },
      },
    });
    await pauseRunForInput(system, {
      spaceId,
      threadId,
      botId,
      runId: run.id,
      attemptId: attempt.id,
      leaseOwner: "worker-1",
      leaseFence: 1,
      onPaused: (tx) => recordApprovalAskedInTransaction(tx, effect.id),
      blocks: [
        {
          kind: "ask",
          approvalEffectId: effect.id,
          text: "Send the email to the landlord?",
          status: "pending",
          actions: [
            { id: "allow", label: "Allow once" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    });
    const card = await system.message.findFirstOrThrow({
      where: { runId: run.id, role: "bot" },
      select: { id: true },
    });
    const answer = (input: { answer: string; expired?: boolean }) =>
      asOwner(() =>
        answerRunInput(prisma, {
          spaceId,
          threadId,
          runId: run.id,
          messageId: card.id,
          answeredByUserId: userId,
          ...input,
        }),
      );
    return { run, effectId: effect.id, answer };
  }

  const auditRows = (runId: string) =>
    system.auditEvent.findMany({
      where: { runId },
      orderBy: { createdAt: "asc" },
      select: {
        action: true,
        actorType: true,
        actorId: true,
        targetId: true,
        outcome: true,
        threadId: true,
        metadata: true,
      },
    });

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    installAuditEventStore(system);
    ({ userId, spaceId, botId, threadId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    ));
    provisioned = true;
  });

  afterAll(async () => {
    installAuditEventStore(undefined);
    try {
      if (prisma && provisioned) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await close?.();
    }
  });

  it("records the ask and the answer that ended its wait under the effect's id", async () => {
    const { run, effectId, answer } = await askToSendEmail();
    expect(await answer({ answer: "allow" })).toBe(true);

    const rows = await auditRows(run.id);
    const bot = { actorType: "bot", actorId: botId, targetId: "send_email", threadId };
    expect(rows).toEqual([
      {
        ...bot,
        action: "guardrail.tool_escalation",
        outcome: "success",
        metadata: { effectId },
      },
      {
        ...bot,
        action: "guardrail.pause",
        outcome: "success",
        metadata: { effectId, resolution: "resumed", durationMs: expect.any(Number) },
      },
      expect.objectContaining({ action: "approval.decided", actorType: "user", actorId: userId }),
    ]);
    // Nothing of the request reaches the log: the effect's id stands in for it.
    expect(JSON.stringify(rows)).not.toMatch(/landlord|boiler/);
  });

  it("ends an expired wait once, as nobody's decision", async () => {
    const { run, effectId, answer } = await askToSendEmail();
    // The expiry job is delivered at least once.
    expect(await answer({ answer: "deny", expired: true })).toBe(true);
    expect(await answer({ answer: "deny", expired: true })).toBe(false);

    expect(await auditRows(run.id)).toMatchObject([
      { action: "guardrail.tool_escalation", outcome: "success", metadata: { effectId } },
      {
        action: "guardrail.pause",
        outcome: "denied",
        metadata: { effectId, resolution: "abandoned", durationMs: expect.any(Number) },
      },
    ]);
  });

  it("ends the wait of a run stopped while it waited as an interruption", async () => {
    const { run, effectId } = await askToSendEmail();
    await asOwner(() =>
      prisma.$transaction((tx) => cancelRunsInTransaction(tx, [run], new Date())),
    );

    expect(await auditRows(run.id)).toMatchObject([
      { action: "guardrail.tool_escalation", outcome: "success", metadata: { effectId } },
      {
        action: "guardrail.interrupted",
        outcome: "denied",
        metadata: { effectId, resolution: "abandoned", durationMs: expect.any(Number) },
      },
    ]);
  });
});
