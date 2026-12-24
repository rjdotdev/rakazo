import { routineWakeupJob } from "@rakazo/adapter-kit";
import { offsetDateTime, routineRepeats } from "@rakazo/core";
import type { Run } from "@rakazo/db";
import type { ScheduleToolDeps } from "../schedule-tools.js";

/** Each check is a model run, so a routine never brings its next one closer than this. */
export const CHECK_SOONER_MIN_MINUTES = 60;

/**
 * Brings the next run of the routine this run belongs to forward, never later, and changes nothing
 * else about it. The next run never falls after the routine's end, so an earlier one cannot either.
 */
export async function checkSoonerFromTool(
  deps: Pick<ScheduleToolDeps, "prisma" | "jobs" | "events">,
  run: Pick<Run, "routineId" | "spaceId" | "botId" | "userId" | "trigger">,
  minutes: unknown,
) {
  if (
    typeof minutes !== "number" ||
    !Number.isInteger(minutes) ||
    minutes < CHECK_SOONER_MIN_MINUTES
  )
    return { error: `minutes must be a whole number, ${CHECK_SOONER_MIN_MINUTES} or more.` };
  const own =
    run.trigger === "routine" && run.routineId
      ? {
          id: run.routineId,
          spaceId: run.spaceId,
          botId: run.botId,
          userId: run.userId,
          active: true,
        }
      : undefined;
  const routine = own && (await deps.prisma.routine.findFirst({ where: own }));
  if (!routine || routine.watch != null || !routineRepeats(routine.crons, false))
    return { error: "Only a repeating routine's own run can check sooner." };
  if (!routine.nextRunAt) return { error: "This is the routine's last run." };
  const sooner = new Date(Date.now() + minutes * 60_000);
  const done = (nextRunAt: Date) => ({
    ok: true as const,
    nextRunAt: offsetDateTime(nextRunAt, routine.timezone),
  });
  if (!(sooner < routine.nextRunAt)) return done(routine.nextRunAt);
  const { count } = await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.routine.updateMany({
      where: { ...own, crons: { equals: routine.crons }, nextRunAt: routine.nextRunAt },
      data: { nextRunAt: sooner },
    });
    if (updated.count) await deps.jobs.enqueueIn(tx, routineWakeupJob(routine.id, sooner));
    return updated;
  });
  if (!count) return { error: "The schedule changed while saving. Try again." };
  await deps.events.publishSpaceChange?.(run.spaceId, "routines");
  return done(sooner);
}
