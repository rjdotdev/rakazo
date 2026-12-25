import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { isBackgroundInputBlock } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import type { RunRecords } from "../runs/assembly/run-assembly-records.js";
import { isUserProgressClientNonce } from "../runs/lifecycle/user-progress.js";
import { routineContinuationNote } from "./routine-run.prompt.js";

const ROUTINE_CONTINUITY_WINDOW_MS = 15 * 60_000;

/**
 * Says the routine's last run just finished, only when that run succeeded on the same instructions
 * and its reply is in this run's history: quiet, compacted or trimmed results get no note.
 */
export async function loadRoutineContinuationNote(
  prisma: Pick<PrismaClient, "run">,
  run: { id: string; routineId: string; threadId: string; userId: string },
  turn: {
    instructions: string;
    now: Date;
    /** Newest first. */
    messages: RunRecords["messages"];
    history: NonNullable<AgentRunRequest["history"]>;
  },
): Promise<string | undefined> {
  const last = await prisma.run.findFirst({
    where: {
      routineId: run.routineId,
      threadId: run.threadId,
      userId: run.userId,
      id: { not: run.id },
      // A queued tick folded into another never ran.
      startedAt: { not: null },
      completedAt: { gte: new Date(turn.now.getTime() - ROUTINE_CONTINUITY_WINDOW_MS) },
    },
    orderBy: { completedAt: "desc" },
    select: {
      id: true,
      status: true,
      completedAt: true,
      task: { select: { prompt: true, routinePromptLength: true } },
    },
  });
  if (last?.status !== "completed") return;
  // Event data follows the saved instructions; a task without a length must match whole.
  const { prompt, routinePromptLength } = last.task;
  if (prompt.slice(0, routinePromptLength ?? prompt.length) !== turn.instructions) return;
  const reply = turn.messages.find((m) => m.runId === last.id && m.role === "bot");
  if (!reply || isUserProgressClientNonce(reply.clientNonce)) return;
  // A card waiting on the user is not the run's result.
  if (storedMessageBlocks(reply).some(isBackgroundInputBlock)) return;
  if (!turn.history.some((entry) => entry.id === reply.id)) return;
  return routineContinuationNote(last.completedAt!);
}
