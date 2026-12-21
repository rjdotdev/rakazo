import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  answerWaitingRunWithTextInTransaction,
  recordRunApprovalDecision,
  retireWaitingQuestionInTransaction,
} from "@rakazo/db";
import type { UserSendInput } from "./thread-send.js";
import type { ThreadTarget } from "./thread-target.js";

type ApprovalCommand = { decision: "allow" | "deny"; messageId: string };

function unavailableApprovalCommand() {
  return new ClientError(
    "CONFLICT",
    "Reply to one pending web access approval in your bot chat, or use the approval card.",
  );
}

export function readComposerApprovalCommand(
  input: UserSendInput,
  targetKind: ThreadTarget["kind"],
  callId: string | undefined,
): ApprovalCommand | undefined {
  if (!input.allowApprovalCommands) return undefined;
  const text = input.text?.trim();
  const decision = text === "/approve" ? "allow" : text === "/deny" ? "deny" : undefined;
  if (!decision) return undefined;
  const messageId = input.replyToMessageId;
  if (
    !messageId ||
    targetKind !== "bot" ||
    callId ||
    input.helperReply ||
    input.fromPage ||
    input.meetingTranscript ||
    input.artifactIds?.length ||
    input.mentions?.length ||
    input.pointSources?.length ||
    input.replyQuotes?.length
  ) {
    throw unavailableApprovalCommand();
  }
  return { decision, messageId };
}

type ComposerAnswer = Omit<Parameters<typeof answerWaitingRunWithTextInTransaction>[1], "runId"> & {
  answerMessageId: string;
};
type AuditedApproval = NonNullable<Parameters<typeof recordRunApprovalDecision>[1]> & {
  runId: string;
};

export async function botComposerAnswers<
  Run extends { id: string; status: string; userId: string },
>(
  tx: Prisma.TransactionClient,
  activeRuns: Run[],
  input: ComposerAnswer,
  options: {
    botId: string;
    userId: string;
    targetedRunId?: string;
    skip: boolean;
    approvalCommand?: ApprovalCommand;
  },
): Promise<{ answered: Run[]; approval?: AuditedApproval }> {
  const waiting = activeRuns.filter(
    (run) => !options.skip && run.status === "waiting_input" && run.userId === options.userId,
  );
  const command = options.approvalCommand;
  if (command) {
    const run = waiting[0];
    if (waiting.length !== 1 || !run || input.replyToMessageId !== command.messageId)
      throw unavailableApprovalCommand();
    const result = await answerWaitingRunWithTextInTransaction(
      tx,
      { ...input, runId: run.id },
      command.decision,
    );
    if (!result?.approval) throw unavailableApprovalCommand();
    return {
      answered: [{ ...run, status: "queued" }],
      approval: { ...result.approval, runId: run.id },
    };
  }

  const answered: Run[] = [];
  for (const run of waiting) {
    if (options.targetedRunId && run.id !== options.targetedRunId) continue;
    const answer = { ...input, runId: run.id };
    if (await answerWaitingRunWithTextInTransaction(tx, answer)) {
      answered.push({ ...run, status: "queued" });
    } else {
      await retireWaitingQuestionInTransaction(tx, { ...answer, botId: options.botId });
    }
  }
  return { answered };
}

export async function recordComposerApproval(actor: Actor, approval: AuditedApproval) {
  const { runId, ...decision } = approval;
  await recordRunApprovalDecision(
    { spaceId: actor.spaceId, answeredByUserId: actor.userId, runId },
    decision,
  );
}
