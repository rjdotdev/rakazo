import type { SkillRecord } from "@rakazo/core";
import { expandSkillReferencesInPrompt, redactSecrets } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { routineRunModelPin } from "../models/model-selection.js";
import { messageToAgentHistoryText } from "../runs/assembly/reply-context.js";
import { isUserProgressClientNonce } from "../runs/lifecycle/user-progress.js";
import { routineTimerScheduledFor } from "./routine-coalescing.js";
import { routineContinuityInstruction } from "./routine-continuity.prompt.js";
import { routineTaskInstructions } from "./routine-watch.js";

/** A non-inChat routine that runs again within this window continues from its last clean run. */
export const ROUTINE_CONTINUITY_WINDOW_MS = 15 * 60_000;

const MS_PER_MINUTE = 60_000;
const TERMINAL_RUN_STATUSES = ["completed", "failed", "cancelled"];

export function savedRoutineInstructions(
  routineId: string | null,
  clientNonce: string | null | undefined,
  task: {
    prompt: string;
    routinePromptLength?: number | null;
    routinePromptSnapshot?: boolean;
  },
): string {
  if (task.routinePromptLength != null) return task.prompt.slice(0, task.routinePromptLength);
  if (task.routinePromptSnapshot || (routineId && routineTimerScheduledFor(routineId, clientNonce)))
    return task.prompt;
  return routineTaskInstructions(task.prompt);
}

type ModelFields = {
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
};

function sameModelPin(run: ModelFields & { modelPinned: boolean }, routine: ModelFields): boolean {
  const runPin = run.modelPinned ? routineRunModelPin(run) : {};
  const routinePin = routineRunModelPin(routine);
  return (
    (runPin.modelProvider ?? null) === (routinePin.modelProvider ?? null) &&
    (runPin.modelId ?? null) === (routinePin.modelId ?? null) &&
    (runPin.thinkingLevel ?? null) === (routinePin.thinkingLevel ?? null)
  );
}

function promptMatchesRoutine(
  instructions: string,
  routinePromptSnapshot: boolean,
  routinePrompt: string,
  agentSkills: readonly SkillRecord[],
): boolean {
  return (
    instructions === routinePrompt ||
    (routinePromptSnapshot &&
      instructions === expandSkillReferencesInPrompt(routinePrompt, agentSkills))
  );
}

export type RoutineContinuityInput = {
  run: ModelFields & {
    id: string;
    spaceId: string;
    botId: string;
    userId: string;
    threadId: string;
    routineId: string;
    routineDefinitionRevision: number | null;
    modelPinned: boolean;
  };
  currentTask: {
    routineInstructions: string;
    routinePromptSnapshot: boolean;
  };
  routine: ModelFields & {
    definitionRevision: number;
    inChat: boolean;
    prompt: string;
  };
  now: Date;
  historyCompactedUpToSeq?: number | null;
  agentSkills: readonly SkillRecord[];
  runSecrets: readonly string[];
};

export async function loadRoutineContinuityPrompt(
  prisma: Pick<PrismaClient, "run" | "message">,
  input: RoutineContinuityInput,
): Promise<string | undefined> {
  const { run, currentTask, routine, now, historyCompactedUpToSeq, agentSkills, runSecrets } =
    input;
  if (
    routine.inChat ||
    run.routineDefinitionRevision == null ||
    run.routineDefinitionRevision !== routine.definitionRevision ||
    !promptMatchesRoutine(
      currentTask.routineInstructions,
      currentTask.routinePromptSnapshot,
      routine.prompt,
      agentSkills,
    ) ||
    !sameModelPin(run, routine)
  ) {
    return undefined;
  }

  const previous = await prisma.run.findFirst({
    where: {
      spaceId: run.spaceId,
      routineId: run.routineId,
      botId: run.botId,
      userId: run.userId,
      threadId: run.threadId,
      id: { not: run.id },
      trigger: "routine",
      status: { in: TERMINAL_RUN_STATUSES },
      completedAt: { not: null },
    },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      status: true,
      completedAt: true,
      clientNonce: true,
      routineDefinitionRevision: true,
      modelProvider: true,
      modelId: true,
      thinkingLevel: true,
      modelPinned: true,
      task: {
        select: { prompt: true, routinePromptLength: true, routinePromptSnapshot: true },
      },
    },
  });
  if (
    previous?.status !== "completed" ||
    !previous.completedAt ||
    !previous.task ||
    previous.routineDefinitionRevision !== run.routineDefinitionRevision
  ) {
    return undefined;
  }

  const elapsedMs = now.getTime() - previous.completedAt.getTime();
  if (elapsedMs < 0 || elapsedMs > ROUTINE_CONTINUITY_WINDOW_MS) return undefined;

  const previousInstructions = savedRoutineInstructions(
    run.routineId,
    previous.clientNonce,
    previous.task,
  );
  if (
    previousInstructions !== currentTask.routineInstructions ||
    !promptMatchesRoutine(
      previousInstructions,
      previous.task.routinePromptSnapshot,
      routine.prompt,
      agentSkills,
    ) ||
    !sameModelPin(previous, routine)
  ) {
    return undefined;
  }

  const message = await prisma.message.findFirst({
    where: {
      runId: previous.id,
      threadId: run.threadId,
      role: "bot",
      ...(historyCompactedUpToSeq == null ? {} : { seq: { gt: historyCompactedUpToSeq } }),
    },
    orderBy: { seq: "desc" },
    select: { id: true, threadId: true, role: true, clientNonce: true, blocks: true },
  });
  if (!message || isUserProgressClientNonce(message.clientNonce)) return undefined;
  const rawSummary = messageToAgentHistoryText(message).trim();
  if (!rawSummary) return undefined;

  return routineContinuityInstruction({
    completedAt: previous.completedAt,
    elapsedMinutes: Math.floor(elapsedMs / MS_PER_MINUTE),
    summary: redactSecrets(rawSummary, runSecrets),
  });
}
