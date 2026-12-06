import type { RoutineEventFilter, RoutineWatch } from "@rakazo/contracts";
import { ROUTINE_WATCH_MIN_MINUTES, RoutineWatchSchema } from "@rakazo/contracts";
import { toolWatchFilter } from "../routines/routine-triggers.js";
import { stableStringify } from "../routines/routine-watch-reading.js";

/** The repeating timing a watch can check on instead of its interval. */
const WATCH_TIMING = ["cron", "every", "unit"] as const;

/** The watch of a `schedule_create` call, and the repeating schedule it checks on, if any. */
export function scheduleWatch(schedule: Record<string, unknown>):
  | {
      success: true;
      data: RoutineWatch;
      filter?: RoutineEventFilter;
      raw: Partial<RoutineWatch> & { contains?: unknown; where?: unknown };
      timing?: { cron: unknown; every: unknown; unit: unknown };
    }
  | { success: false; error: string } {
  const timed = (key: string) => (WATCH_TIMING as readonly string[]).includes(key);
  const others = Object.keys(schedule).filter((key) => key !== "watch" && !timed(key));
  if (others.length) {
    const named =
      others.length > 1 ? `${others.slice(0, -1).join(", ")} or ${others.at(-1)}` : others[0];
    return {
      success: false,
      error: `A watch takes its first reading now, then checks on a repeating cron or every/unit, or every watch.everyMinutes minutes (${ROUTINE_WATCH_MIN_MINUTES} to 1440). Call again without ${named}.`,
    };
  }
  const timing = Object.keys(schedule).some(timed)
    ? { cron: schedule.cron, every: schedule.every, unit: schedule.unit }
    : undefined;
  // Some models send the object as JSON text; take it either way.
  let raw = schedule.watch;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {
        success: false,
        error: 'watch must be an object like {"kind":"files","paths":["inbox/"]}.',
      };
    }
  }
  const parsed = RoutineWatchSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  if (timing && (raw as Partial<RoutineWatch>).everyMinutes !== undefined) {
    return {
      success: false,
      error:
        "A watch on a schedule checks at the scheduled times. Call again without everyMinutes.",
    };
  }
  const condition = toolWatchFilter(raw, parsed.data);
  if ("error" in condition) return { success: false, error: condition.error };
  return {
    success: true,
    data: parsed.data,
    ...condition,
    raw: raw as Partial<RoutineWatch>,
    ...(timing ? { timing } : {}),
  };
}

export function mcpWatchEdit(
  input: unknown,
  watch: RoutineWatch | null,
  currentFilter?: RoutineEventFilter,
):
  | { error: string }
  | {
      watch: RoutineWatch | null;
      eventChanged?: boolean;
      filters?: { watch?: RoutineEventFilter };
    } {
  if (input === undefined) return { watch };
  const parsed = scheduleWatch({ watch: input });
  if (!parsed.success) return { error: parsed.error };
  if (watch?.kind !== "mcp" || parsed.data.kind !== "mcp") {
    return { error: "Editing the event source requires an existing MCP event watch." };
  }
  const { raw } = parsed;
  const next = {
    ...parsed.data,
    everyMinutes: raw.everyMinutes ?? watch.everyMinutes,
    loud: raw.loud ?? watch.loud,
  };
  const eventChanged = stableStringify(next.mcpEvent) !== stableStringify(watch.mcpEvent);
  const filters =
    (Object.hasOwn(raw, "contains") || Object.hasOwn(raw, "where")) &&
    stableStringify(parsed.filter) !== stableStringify(currentFilter)
      ? { watch: parsed.filter }
      : undefined;
  return { watch: next, eventChanged, filters };
}
