// @vitest-environment jsdom

import type { Bot, Routine } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../lib/query/query", async (importOriginal) => {
  const [{ QueryClient }, actual] = await Promise.all([
    import("@tanstack/react-query"),
    importOriginal<typeof import("../../lib/query/query")>(),
  ]);
  return {
    ...actual,
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  };
});

import type { SpaceQueries } from "../../lib/query/query";
import { queryClient, spaceQueries } from "../../lib/query/query";
import { spaceChanged } from "../../lib/query/space-changes";
import type { ThreadState } from "./chat/use-thread-state";
import { useRoutineList } from "./use-routine-list";

const routine = (lastRunFailed: boolean, overrides: Partial<Routine> = {}): Routine => ({
  id: "r1",
  botId: "bot-1",
  name: "Morning digest",
  prompt: "Summarize",
  crons: ["0 9 * * *"],
  timezone: "UTC",
  active: true,
  notify: true,
  inChat: false,
  webhookEnabled: false,
  githubEnabled: false,
  messageProvider: null,
  emailSenders: null,
  eventFilters: {},
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  watch: null,
  watchState: null,
  lastRunAt: null,
  nextRunAt: null,
  endsAt: null,
  lastRunFailed,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
});

it("updates the displayed routine list on global run signals through fail, retry, and success", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce([routine(true)])
    .mockResolvedValueOnce([routine(true)])
    .mockResolvedValueOnce([routine(false)]);
  const baseQueries = spaceQueries("user-1", "space-1");
  const key = baseQueries.routines.list.queryKey({ input: { botId: "bot-1" } });
  const initial = [routine(false)];
  queryClient.setQueryData(key, initial);
  const queries = {
    routines: {
      list: {
        queryKey: baseQueries.routines.list.queryKey,
        queryOptions: (args: { input: { botId: string } }) => ({
          ...baseQueries.routines.list.queryOptions(args),
          queryFn: read,
        }),
      },
    },
  } as unknown as SpaceQueries;

  function Harness() {
    const [routines, setRoutines] = useState<Routine[]>(initial);
    const [routinesBotId, setRoutinesBotId] = useState<string | null>("bot-1");
    const list = useRoutineList({
      rpc: {} as never,
      queries,
      thread: {
        routines,
        setRoutines,
        routinesBotId,
        setRoutinesBotId,
        snapshot: null,
      } as unknown as ThreadState,
      active: { id: "bot-1" } as Bot,
      inGroup: false,
      activeBotId: { current: "bot-1" },
      refreshThread: vi.fn(),
      startRoutine: vi.fn(),
      runFromList: vi.fn(),
      stopRun: vi.fn(),
      setSendError: vi.fn(),
    });
    return <span>{list.routines[0]?.lastRunFailed ? "failed" : "ok"}</span>;
  }

  await act(async () => {
    root.render(<Harness />);
    await flush();
  });
  expect(container.textContent).toBe("ok");

  await act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(container.textContent).toBe("failed");

  await act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe("failed");

  await act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });
  expect(read).toHaveBeenCalledTimes(3);
  expect(container.textContent).toBe("ok");
});

it("overlays only pending toggles so a toggle on A cannot drop B's refresh or A's dot update", async () => {
  const toggleA = deferred<void>();
  const baseQueries = spaceQueries("user-1", "space-1");
  const initialA = [routine(false, { id: "ra", botId: "bot-a", active: true })];
  const initialB = [routine(false, { id: "rb", botId: "bot-b", active: true })];
  queryClient.setQueryData(
    baseQueries.routines.list.queryKey({ input: { botId: "bot-a" } }),
    initialA,
  );
  queryClient.setQueryData(
    baseQueries.routines.list.queryKey({ input: { botId: "bot-b" } }),
    initialB,
  );
  const reads = {
    "bot-a": vi.fn().mockResolvedValue([routine(true, { id: "ra", botId: "bot-a", active: true })]),
    "bot-b": vi.fn().mockResolvedValue([routine(true, { id: "rb", botId: "bot-b", active: true })]),
  };
  const queries = {
    routines: {
      list: {
        queryKey: baseQueries.routines.list.queryKey,
        queryOptions: (args: { input: { botId: string } }) => ({
          ...baseQueries.routines.list.queryOptions(args),
          queryFn: reads[args.input.botId as keyof typeof reads],
        }),
      },
    },
  } as unknown as SpaceQueries;
  const activeBotId = { current: "bot-a" };
  let triggerToggle!: () => void;
  let switchToB!: () => void;

  function Harness() {
    const [active, setActive] = useState("bot-a");
    const [routines, setRoutines] = useState<Routine[]>(initialA);
    const [routinesBotId, setRoutinesBotId] = useState<string | null>("bot-a");
    const list = useRoutineList({
      rpc: { routines: { update: () => toggleA.promise } } as never,
      queries,
      thread: {
        routines,
        setRoutines,
        routinesBotId,
        setRoutinesBotId,
        snapshot: null,
      } as unknown as ThreadState,
      active: { id: active } as Bot,
      inGroup: false,
      activeBotId,
      refreshThread: vi.fn(),
      startRoutine: vi.fn(),
      runFromList: vi.fn(),
      stopRun: vi.fn(),
      setSendError: vi.fn(),
    });
    triggerToggle = () => list.onToggle(list.routines[0]!, false);
    switchToB = () => {
      activeBotId.current = "bot-b";
      setActive("bot-b");
      setRoutines(initialB);
      setRoutinesBotId("bot-b");
    };
    const row = list.routines[0];
    return (
      <span>{`${row?.id}:${row?.active ? "on" : "off"}:${row?.lastRunFailed ? "failed" : "ok"}`}</span>
    );
  }

  await act(async () => {
    root.render(<Harness />);
    await flush();
  });
  await act(async () => {
    triggerToggle();
    await flush();
  });
  expect(container.textContent).toBe("ra:off:ok");

  await act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });
  expect(container.textContent).toBe("ra:off:failed");

  await act(async () => {
    switchToB();
    await flush();
  });
  expect(container.textContent).toBe("rb:on:ok");

  await act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });
  expect(container.textContent).toBe("rb:on:failed");

  await act(async () => {
    toggleA.resolve();
    await flush();
  });
  expect(container.textContent).toBe("rb:on:failed");
});
