import { routineWakeupJob } from "@rakazo/adapter-kit";
import { offsetDateTime, routineRepeats, unevenInterval } from "@rakazo/core";
import type { Run } from "@rakazo/db";
import type { ScheduleToolDeps } from "../schedule-tools.js";

/** Brings this routine run's next run forward, never under an hour from now and never later. */
export async function runRoutineSooner(
  deps: Pick<ScheduleToolDeps, "prisma" | "jobs" | "events">,
  run: Pick<Run, "trigger" | "routineId" | "spaceId" | "botId" | "userId">,
  minutes: unknown,
) {
  const { spaceId, botId, userId } = run;
  const id = (run.trigger === "routine" && run.routineId) || "";
  const own = { id, spaceId, botId, userId, active: true };
  const routine = await deps.prisma.routine.findFirst({ where: own });
  const next = routine?.nextRunAt;
  // An uneven interval counts from its last run, so an early one would move the rest.
  if (!next || !routineRepeats(routine.crons, false) || routine.crons.some(unevenInterval))
    return { error: "Only a daily, weekly or similar routine with a next run can do this." };
  const asked = Date.now() + Math.max(60, Number(minutes) || 0) * 60_000;
  const nextRunAt = new Date(Math.min(asked, next.getTime()));
  const moved = await deps.prisma.$transaction(async (tx) => {
    const where = { ...own, nextRunAt: next };
    const { count } = await tx.routine.updateMany({ where, data: { nextRunAt } });
    if (count) await deps.jobs.enqueueIn(tx, routineWakeupJob(id, nextRunAt));
    return count > 0;
  });
  if (!moved) return { error: "The schedule changed while saving. Try again." };
  await deps.events.publishSpaceChange?.(spaceId, "routines");
  return { ok: true as const, nextRunAt: offsetDateTime(nextRunAt, routine.timezone) };
}
