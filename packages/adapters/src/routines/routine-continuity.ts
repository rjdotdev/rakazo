import type { SkillRecord } from "@rakazo/core";
import { expandSkillReferencesInPrompt, redactSecrets } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { routineRunModelPin } from "../models/model-selection.js";
import { messageToAgentHistoryText } from "../runs/assembly/reply-context.js";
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

type RoutineModelFields = {
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
};

function modelPinTuple(pin: ReturnType<typeof routineRunModelPin>) {
  return {
    modelProvider: pin.modelProvider ?? null,
    modelId: pin.modelId ?? null,
    thinkingLevel: pin.thinkingLevel ?? null,
  };
}

function routineModelChanged(
  run: RoutineModelFields & { modelPinned: boolean },
  routine: RoutineModelFields,
): boolean {
  const runPin = modelPinTuple(run.modelPinned ? routineRunModelPin(run) : {});
  const routinePin = modelPinTuple(routineRunModelPin(routine));
  return (
    runPin.modelProvider !== routinePin.modelProvider ||
    runPin.modelId !== routinePin.modelId ||
    runPin.thinkingLevel !== routinePin.thinkingLevel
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

type RoutineContinuity = {
  completedAt: Date;
  elapsedMinutes: number;
  summary: string;
};

export type RoutineContinuityInput = {
  run: RoutineModelFields & {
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
  routine: RoutineModelFields & {
    definitionRevision: number;
    inChat: boolean;
    prompt: string;
  };
  now: Date;
  historyCompactedUpToSeq?: number | null;
  agentSkills: readonly SkillRecord[];
  runSecrets: readonly string[];
};

async function loadRoutineContinuity(
  prisma: Pick<PrismaClient, "run" | "message">,
  input: RoutineContinuityInput,
): Promise<RoutineContinuity | undefined> {
  const { run, currentTask, routine, now, historyCompactedUpToSeq, agentSkills, runSecrets } =
    input;
  if (routine.inChat || run.routineDefinitionRevision == null) return undefined;
  if (run.routineDefinitionRevision !== routine.definitionRevision) return undefined;
  if (
    !promptMatchesRoutine(
      currentTask.routineInstructions,
      currentTask.routinePromptSnapshot,
      routine.prompt,
      agentSkills,
    )
  ) {
    return undefined;
  }
  if (routineModelChanged(run, routine)) return undefined;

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
        select: {
          prompt: true,
          routinePromptLength: true,
          routinePromptSnapshot: true,
        },
      },
    },
  });
  if (previous?.status !== "completed" || !previous.completedAt || !previous.task) return undefined;
  if (previous.routineDefinitionRevision !== run.routineDefinitionRevision) return undefined;

  const elapsedMs = now.getTime() - previous.completedAt.getTime();
  if (elapsedMs < 0 || elapsedMs > ROUTINE_CONTINUITY_WINDOW_MS) return undefined;

  const previousInstructions = savedRoutineInstructions(
    run.routineId,
    previous.clientNonce,
    previous.task,
  );
  if (
    !promptMatchesRoutine(
      previousInstructions,
      previous.task.routinePromptSnapshot,
      routine.prompt,
      agentSkills,
    ) ||
    previousInstructions !== currentTask.routineInstructions
  ) {
    return undefined;
  }
  if (routineModelChanged(previous, routine)) return undefined;

  const message = await prisma.message.findFirst({
    where: {
      runId: previous.id,
      threadId: run.threadId,
      role: "bot",
      ...(historyCompactedUpToSeq == null ? {} : { seq: { gt: historyCompactedUpToSeq } }),
    },
    orderBy: { seq: "desc" },
    select: { id: true, threadId: true, role: true, blocks: true },
  });
  if (!message) return undefined;

  const rawSummary = messageToAgentHistoryText(message).trim();
  if (!rawSummary) return undefined;

  return {
    completedAt: previous.completedAt,
    elapsedMinutes: Math.floor(elapsedMs / MS_PER_MINUTE),
    summary: redactSecrets(rawSummary, runSecrets),
  };
}

export async function loadRoutineContinuityPrompt(
  prisma: Pick<PrismaClient, "run" | "message">,
  input: RoutineContinuityInput,
): Promise<string | undefined> {
  const continuity = await loadRoutineContinuity(prisma, input);
  return continuity ? routineContinuityInstruction(continuity) : undefined;
}
