import type { Bot, Routine, ThreadSnapshot } from "@rakazo/contracts";
import { isActive } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps, RefObject } from "react";
import { useRef } from "react";
import type { SpaceQueries } from "../../lib/query/query";
import { queryClient } from "../../lib/query/query";
import type { createSpaceRpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { routineNeedsOneShotArm } from "../../lib/routines/routine-draft";
import type { RoutineList } from "../routines/RoutineList";
import type { ThreadState } from "./chat/use-thread-state";

/** The open bot's routine list: what it shows while the bot's routines load, and its switches. */
export function useRoutineList({
  rpc,
  queries,
  thread,
  active,
  inGroup,
  activeBotId,
  refreshThread,
  startRoutine,
  runFromList,
  stopRun,
  setSendError,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  thread: ThreadState;
  active: Bot | undefined;
  inGroup: boolean;
  activeBotId: RefObject<string | undefined>;
  refreshThread: (botId: string) => Promise<ThreadSnapshot>;
  startRoutine: (routine?: Routine) => void;
  runFromList: ComponentProps<typeof RoutineList>["onRun"];
  stopRun: () => Promise<unknown>;
  setSendError: (error: string | null) => void;
}): Omit<ComponentProps<typeof RoutineList>, "preview"> {
  const botId = inGroup ? undefined : active?.id;
  // Keep an active observer so global run signals (including group-backed routine runs) refresh
  // the displayed list; staleTime: Infinity avoids adding a duplicate fetch on bot switch.
  const routinesQuery = useQuery(
    {
      ...queries.routines.list.queryOptions({ input: { botId: botId ?? "" } }),
      enabled: Boolean(botId),
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnMount: false,
    },
    queryClient,
  );
  // The on/off choice still to send for each routine whose switch was just pressed.
  const routineToggles = useRef(new Map<string, boolean>());
  const { snapshot } = thread;
  const rows = !botId
    ? []
    : (routinesQuery.data ?? (thread.routinesBotId === botId ? thread.routines : []));
  return {
    routines:
      routineToggles.current.size === 0
        ? rows
        : rows.map((item) => {
            const pending = routineToggles.current.get(item.id);
            return pending === undefined ? item : { ...item, active: pending };
          }),
    // A bot opened for the first time has no routines to show yet, which is not the same as none.
    loaded: !botId || routinesQuery.data !== undefined || thread.routinesBotId === botId,
    runningRoutineId:
      snapshot?.run && isActive(snapshot.run.status)
        ? (snapshot.run.routineId ?? undefined)
        : undefined,
    onCreate: () => startRoutine(),
    onEdit: startRoutine,
    onRun: runFromList,
    onStop: () => void stopRun(),
    onToggle: (routine, on) => {
      // A one-shot that never ran needs a run time, which only its editor can take.
      if (on && routineNeedsOneShotArm(routine, routine.crons)) {
        startRoutine(routine);
        return;
      }
      thread.setRoutines((current) =>
        current.map((item) => (item.id === routine.id ? { ...item, active: on } : item)),
      );
      // One update per routine at a time, so quick presses cannot race; the last one wins.
      const queued = routineToggles.current.get(routine.id);
      routineToggles.current.set(routine.id, on);
      if (queued !== undefined) return;
      const routineKey = queries.routines.list.queryKey({ input: { botId: routine.botId } });
      void (async () => {
        let sent: boolean | undefined;
        try {
          while (true) {
            const target = routineToggles.current.get(routine.id);
            if (target === sent || target === undefined) break;
            sent = target;
            await rpc.routines.update({ routineId: routine.id, active: target });
            await queryClient.cancelQueries({ queryKey: routineKey, exact: true });
            queryClient.setQueryData(routineKey, (current) =>
              current?.map((item) => (item.id === routine.id ? { ...item, active: target } : item)),
            );
          }
        } catch (error) {
          setSendError(errorText(error));
        } finally {
          routineToggles.current.delete(routine.id);
          // Another bot opened since must not have its own refresh superseded.
          if (activeBotId.current === routine.botId)
            void bestEffort("refresh thread after routine toggle", refreshThread(routine.botId));
        }
      })();
    },
  };
}
