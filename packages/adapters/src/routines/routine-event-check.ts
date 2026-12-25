import { withAbort } from "@rakazo/core";
import { bestEffort, getLogger } from "@rakazo/logging";
import { uncheckedRoutinesNote } from "./routine-event-check.prompt.js";
import { storedRoutineFilter } from "./routine-triggers.js";

type DescribedSource = "webhook" | "email";
type StoredRoutine = { id: string; name: string; eventFilters: unknown };

export type RoutineEventQuestion = {
  bot: { id: string; spaceId: string; userId: string };
  description: string;
  event: string;
  signal: AbortSignal;
};

export interface RoutineEventJudge {
  /** Whether the event fits the description; undefined when it cannot tell. */
  fits(question: RoutineEventQuestion): Promise<boolean | undefined>;
}

/** A webhook's sender waits for the answer and often gives up after 5 seconds; a mail relay waits. */
const CHECK_TIMEOUT_MS = { webhook: 4_000, email: 20_000 };

const descriptionOf = (routine: StoredRoutine, source: DescribedSource) =>
  storedRoutineFilter(routine, source)?.description;

/** The routines an event starts at once, apart from those it is checked for first. */
export function splitDescribedRoutines<T extends StoredRoutine>(
  routines: readonly T[],
  source: DescribedSource,
) {
  return {
    plain: routines.filter((routine) => !descriptionOf(routine, source)),
    described: routines.filter((routine) => descriptionOf(routine, source)),
  };
}

/**
 * Up to `max` described routines whose description the event fits, as a delivery of their own. A
 * check that fails or cannot tell starts the routine, with a note that says so.
 */
export async function routinesFittingEvent<T extends StoredRoutine>(
  judge: RoutineEventJudge | undefined,
  bot: RoutineEventQuestion["bot"],
  routines: readonly T[],
  event: { source: DescribedSource; key: string | undefined; payload: Record<string, unknown> },
  max: number,
): Promise<{ routines: T[]; idempotencyKey: string | undefined; note?: string }> {
  const check = async (routine: T) => {
    const description = descriptionOf(routine, event.source) ?? "";
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS[event.source]);
    const question = { bot, description, event: JSON.stringify(event.payload), signal };
    const fits =
      judge && (await bestEffort("check routine event", withAbort(judge.fits(question), signal)));
    if (fits === undefined)
      getLogger().warn("routine event started unchecked", { routineId: routine.id });
    if (fits === false)
      getLogger().info("routine event did not fit its description", { routineId: routine.id });
    return { routine, description, fits };
  };
  const starting = (await Promise.all(routines.map(check)))
    .filter(({ fits }) => fits !== false)
    .slice(0, max);
  const unchecked = starting.filter(({ fits }) => fits === undefined);
  return {
    routines: starting.map(({ routine }) => routine),
    // Apart from the key of the routines started without a check, so neither hides the other's.
    idempotencyKey: event.key && `described\0${event.key}`,
    ...(unchecked.length
      ? {
          note: uncheckedRoutinesNote(
            unchecked.map(({ routine, description }) => ({ name: routine.name, description })),
          ),
        }
      : {}),
  };
}
