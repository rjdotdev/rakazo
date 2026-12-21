// @vitest-environment jsdom

import type { Bot, Routine } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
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

const routine = (lastRunFailed: boolean): Routine => ({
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
