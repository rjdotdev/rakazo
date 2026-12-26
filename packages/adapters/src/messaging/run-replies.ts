import { HELPER_RESULT_TRIGGER } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";

/** The run whose messages are sent, with where a subagent's result came from. */
export type RepliedRun = {
  id: string;
  threadId: string;
  trigger: string;
  delegatedFromRunId: string | null;
};

/**
 * What the bot said in a run, in order. A subagent's result also has what the subagent showed in
 * this chat before its questions, which are not part of it.
 */
export async function runReplies(
  prisma: Pick<PrismaClient, "message">,
  run: RepliedRun,
  only: Prisma.MessageWhereInput = {},
) {
  const subagentRunId = run.trigger === HELPER_RESULT_TRIGGER ? run.delegatedFromRunId : null;
  const rows = await prisma.message.findMany({
    where: {
      role: "bot",
      ...(subagentRunId
        ? { OR: [{ runId: run.id }, { runId: subagentRunId, threadId: run.threadId }] }
        : { runId: run.id }),
      ...only,
    },
    orderBy: { seq: "asc" },
  });
  return rows.filter(
    (row) =>
      row.runId === run.id || !storedMessageBlocks(row).some((block) => block.kind === "ask"),
  );
}
