import { routineWakeupJob } from "@rakazo/adapter-kit";
import { offsetDateTime, routineRepeats, unevenInterval } from "@rakazo/core";
import type { Run } from "@rakazo/db";
import type { ScheduleToolDeps } from "../schedule-tools.js";

/** Each run costs a model call, so a routine never brings its next one closer than this. */
const MIN_MINUTES = 60;

/** Brings the next run of the routine this run belongs to forward, never later. */
export async function runRoutineSooner(
  deps: Pick<ScheduleToolDeps, "prisma" | "jobs" | "events">,
  run: Pick<Run, "routineId" | "spaceId" | "botId" | "userId" | "trigger">,
  minutes: unknown,
) {
  const { spaceId, botId, userId } = run;
  const own = { id: run.routineId ?? "", spaceId, botId, userId, active: true };
  const routine =
    run.trigger === "routine" ? await deps.prisma.routine.findFirst({ where: own }) : null;
  // An uneven interval counts from its last run, so an early one would move the rest.
  if (
    !routine?.nextRunAt ||
    !routineRepeats(routine.crons, false) ||
    routine.crons.some((cron) => unevenInterval(cron))
  )
    return { error: "Only a daily, weekly or similar routine with a next run can do this." };
  const sooner = new Date(Date.now() + Math.max(MIN_MINUTES, Number(minutes)) * 60_000);
  const moves = sooner < routine.nextRunAt;
  if (moves) {
    const moved = await deps.prisma.$transaction(async (tx) => {
      const { count } = await tx.routine.updateMany({
        where: { ...own, crons: { equals: routine.crons }, nextRunAt: routine.nextRunAt },
        data: { nextRunAt: sooner },
      });
      if (count) await deps.jobs.enqueueIn(tx, routineWakeupJob(routine.id, sooner));
      return count > 0;
    });
    if (!moved) return { error: "The schedule changed while saving. Try again." };
    await deps.events.publishSpaceChange?.(spaceId, "routines");
  }
  const nextRunAt = moves ? sooner : routine.nextRunAt;
  return { ok: true as const, nextRunAt: offsetDateTime(nextRunAt, routine.timezone) };
}
