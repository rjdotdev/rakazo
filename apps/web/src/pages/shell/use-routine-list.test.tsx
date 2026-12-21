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

const signalRuns = () =>
  act(async () => {
    await spaceChanged("runs", queryClient);
    await flush();
  });

async function mount(
  initial: Record<string, Routine[]>,
  reads: Record<string, () => Promise<Routine[]>>,
  update: () => Promise<unknown> = async () => undefined,
  refreshThread: (botId: string) => Promise<unknown> = vi.fn(async () => undefined),
) {
  const baseQueries = spaceQueries("user-1", "space-1");
  const botIds = Object.keys(initial);
  const firstBot = botIds[0]!;
  for (const botId of botIds) {
    queryClient.setQueryData(
      baseQueries.routines.list.queryKey({ input: { botId } }),
      initial[botId],
    );
  }
  const queries = {
    routines: {
      list: {
        queryKey: baseQueries.routines.list.queryKey,
        queryOptions: (args: { input: { botId: string } }) => ({
          ...baseQueries.routines.list.queryOptions(args),
          queryFn: reads[args.input.botId],
        }),
      },
    },
  } as unknown as SpaceQueries;
  const activeBotId = { current: firstBot };
  let toggle!: (on: boolean) => void;
  let open!: (botId: string) => void;

  function Harness() {
    const [active, setActive] = useState(firstBot);
    const [routines, setRoutines] = useState<Routine[]>(initial[firstBot]!);
    const [routinesBotId, setRoutinesBotId] = useState<string | null>(firstBot);
    const list = useRoutineList({
      rpc: { routines: { update } } as never,
      queries,
      thread: {
        routines,
        setRoutines,
        routinesBotId,
        setRoutinesBotId,
        snapshot: null,
      } as ThreadState,
      active: { id: active } as Bot,
      inGroup: false,
      activeBotId,
      refreshThread: refreshThread as never,
      startRoutine: vi.fn(),
      runFromList: vi.fn(),
      stopRun: vi.fn(),
      setSendError: vi.fn(),
    });
    toggle = (on) => list.onToggle(list.routines[0]!, on);
    open = (botId) => {
      activeBotId.current = botId;
      setActive(botId);
      setRoutines(initial[botId]!);
      setRoutinesBotId(botId);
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
  return {
    toggle: (on = false) =>
      act(async () => {
        toggle(on);
        await flush();
      }),
    open: (botId: string) =>
      act(async () => {
        open(botId);
        await flush();
      }),
  };
}

it("updates the displayed routine list on global run signals through fail, retry, and success", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce([routine(true)])
    .mockResolvedValueOnce([routine(true)])
    .mockResolvedValueOnce([routine(false)]);
  await mount({ "bot-1": [routine(false)] }, { "bot-1": read });
  expect(container.textContent).toBe("r1:on:ok");

  await signalRuns();
  expect(read).toHaveBeenCalledTimes(1);
  expect(container.textContent).toBe("r1:on:failed");

  await signalRuns();
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe("r1:on:failed");

  await signalRuns();
  expect(read).toHaveBeenCalledTimes(3);
  expect(container.textContent).toBe("r1:on:ok");
});

it("overlays only pending toggles so a toggle on A cannot drop B's refresh or A's dot update", async () => {
  const toggleA = deferred<void>();
  const view = await mount(
    {
      "bot-a": [routine(false, { id: "ra", botId: "bot-a" })],
      "bot-b": [routine(false, { id: "rb", botId: "bot-b" })],
    },
    {
      "bot-a": vi.fn().mockResolvedValue([routine(true, { id: "ra", botId: "bot-a" })]),
      "bot-b": vi.fn().mockResolvedValue([routine(true, { id: "rb", botId: "bot-b" })]),
    },
    () => toggleA.promise,
  );
  await view.toggle();
  expect(container.textContent).toBe("ra:off:ok");

  await signalRuns();
  expect(container.textContent).toBe("ra:off:failed");

  await view.open("bot-b");
  expect(container.textContent).toBe("rb:on:ok");

  await signalRuns();
  expect(container.textContent).toBe("rb:on:failed");

  await act(async () => {
    toggleA.resolve();
    await flush();
  });
  expect(container.textContent).toBe("rb:on:failed");
});

it("cancels a pre-toggle in-flight read before writing committed toggle state and keeps newer flips", async () => {
  const toggleOff = deferred<void>();
  const staleRead = deferred<Routine[]>();
  const refreshThread = vi.fn(async () => undefined);
  const view = await mount(
    { "bot-1": [routine(false)] },
    { "bot-1": () => staleRead.promise },
    () => toggleOff.promise,
    refreshThread,
  );
  await view.toggle(false);
  await act(async () => {
    void spaceChanged("runs", queryClient);
    await flush();
    toggleOff.resolve();
    await flush();
  });
  expect(refreshThread).toHaveBeenCalledWith("bot-1");
  await act(async () => {
    staleRead.resolve([routine(true, { active: true })]);
    await flush();
  });
  expect(container.textContent).toBe("r1:off:ok");

  await view.toggle(true);
  expect(container.textContent).toBe("r1:on:ok");
});
