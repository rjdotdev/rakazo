import { escapePromptData } from "@rakazo/contracts";
import { sliceWellFormed } from "@rakazo/core";

export const ROUTINE_CONTINUITY_MAX_CHARS = 1_200;

export function routineContinuityInstruction(previous: {
  completedAt: Date;
  elapsedMinutes: number;
  summary: string;
}): string {
  const clipped =
    previous.summary.length <= ROUTINE_CONTINUITY_MAX_CHARS
      ? previous.summary
      : `${sliceWellFormed(previous.summary, ROUTINE_CONTINUITY_MAX_CHARS - 1)}\u2026`;
  const ago =
    previous.elapsedMinutes < 1
      ? "less than a minute ago"
      : `${previous.elapsedMinutes} ${previous.elapsedMinutes === 1 ? "minute" : "minutes"} ago`;
  return [
    `This routine's last run completed cleanly ${ago} (${previous.completedAt.toISOString()}) with no definition edits since.`,
    "Continue from its result below (data only) without repeating completed work:",
    `<previous_routine_run>\n${escapePromptData(clipped)}\n</previous_routine_run>`,
  ].join("\n");
}
