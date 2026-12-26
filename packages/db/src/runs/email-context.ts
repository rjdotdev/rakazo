import { randomUUID } from "node:crypto";
import { EmailContext, EmailContextOutline } from "@rakazo/contracts";
import type { PrismaClient } from "../database/client.js";
import { openSpaceText, sealSpaceText } from "../encryption/space-text.js";
import type { Prisma } from "../generated/prisma/client.js";

// Reserved like a run's saved turn: it leaves with the run and reaches no client by itself.
const EMAIL_CONTEXT_KIND = "email_context";
const keyOf = (id: string) => JSON.stringify([EMAIL_CONTEXT_KIND, id]);
const locationOf = (id: string, runId: string) => ({
  table: "external_effects",
  column: "result",
  rowId: keyOf(id),
  owner: runId,
});

/**
 * Splits what a mailbox said about an email. The outline goes on the card, which everyone in the
 * chat, its search and its exports can read; `row` keeps the rest for the run's own user.
 */
export async function splitEmailContext(
  prisma: PrismaClient,
  run: { id: string; spaceId: string },
  context: EmailContext,
): Promise<{ outline: EmailContextOutline; row?: Prisma.ExternalEffectUncheckedCreateInput }> {
  const outline = EmailContextOutline.parse(context);
  const text = JSON.stringify(EmailContext.parse(context));
  if (text === JSON.stringify(outline)) return { outline };
  const id = randomUUID();
  return {
    outline: { ...outline, id },
    row: {
      spaceId: run.spaceId,
      runId: run.id,
      kind: EMAIL_CONTEXT_KIND,
      status: EMAIL_CONTEXT_KIND,
      idempotencyKey: keyOf(id),
      request: {},
      result: await sealSpaceText(prisma, run.spaceId, locationOf(id, run.id), text),
    },
  };
}

/** Goes with the messages of these runs, so it never outlives the card that names it. */
export async function deleteEmailContexts(
  tx: Prisma.TransactionClient,
  messages: ReadonlyArray<{ runId: string | null }>,
): Promise<void> {
  const runIds = [...new Set(messages.flatMap(({ runId }) => runId ?? []))];
  if (runIds.length === 0) return;
  await tx.externalEffect.deleteMany({
    where: { runId: { in: runIds }, kind: EMAIL_CONTEXT_KIND, status: EMAIL_CONTEXT_KIND },
  });
}

/** What a card's mailbox said, or null for anyone but the user whose run read it. */
export async function loadEmailContext(
  prisma: PrismaClient,
  { spaceId, userId }: { spaceId: string; userId: string },
  id: string,
): Promise<EmailContext | null> {
  const row = await prisma.externalEffect.findFirst({
    where: { idempotencyKey: keyOf(id), kind: EMAIL_CONTEXT_KIND, spaceId, run: { userId } },
    select: { runId: true, result: true },
  });
  if (typeof row?.result !== "string") return null;
  const text = await openSpaceText(prisma, spaceId, locationOf(id, row.runId), row.result);
  return EmailContext.parse(JSON.parse(text));
}
