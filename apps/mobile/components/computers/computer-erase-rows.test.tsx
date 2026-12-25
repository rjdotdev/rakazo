// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred } from "@rakazo/core/test-async";
import { notifyManager } from "@tanstack/react-query";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query/query";
import { useComputerEraseRows } from "./computer-erase";

const { rpc, alert } = vi.hoisted(() => ({ rpc: vi.fn(), alert: vi.fn() }));
vi.mock("../../lib/api/api", () => ({
  rpc,
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async (spaceId?: string) => ({
    apiBase: "http://api.test",
    sessionGeneration: 1,
    headers: { "x-rakazo-space-id": spaceId ?? "space-1" },
  }),
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/computers/computer", () => ({ COMPUTER_LIFECYCLE_TIMEOUT_MS: 1 }));
vi.mock("react-native", () => ({
  Alert: { alert },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("../settings/settings-group", () => ({
  SettingsRow: ({
    title,
    onPress,
    disabled,
  }: {
    title: string;
    onPress: () => void;
    disabled?: boolean;
  }) => createElement("button", { type: "button", onClick: onPress, disabled }, title),
}));

// Cache updates reach the screen inside act instead of on a later timer.
notifyManager.setScheduler((callback) => callback());

function Rows() {
  return createElement("div", null, ...useComputerEraseRows("bot-1"));
}

const before = { computerId: "computer-1", eraseBots: ["Atlas"] };
const statuses = vi.fn();
const erase = vi.fn();
let root: Root;
let container: HTMLDivElement;
const row = () => container.querySelector("button")!;
const press = () => act(async () => row().click());

beforeEach(async () => {
  i18n.activate("en");
  vi.clearAllMocks();
  queryClient.clear();
  statuses.mockReset().mockResolvedValue(before);
  erase.mockReset().mockResolvedValue(before);
  rpc.mockImplementation((procedure: string, input: unknown) =>
    procedure === "computer/status" ? statuses() : erase(input),
  );
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(createElement(Rows)));
});
afterEach(() => act(() => root.unmount()));

it("names the bots read on the tap and erases that computer", async () => {
  const fresh = deferred<typeof before>();
  statuses.mockReturnValueOnce(fresh.promise);
  await press();
  expect(row().textContent).toBe("Checking…");
  expect(row().disabled).toBe(true);
  expect(alert).not.toHaveBeenCalled();

  await act(async () => fresh.resolve({ computerId: "computer-2", eraseBots: ["Atlas", "Fern"] }));
  await vi.waitFor(() => expect(alert).toHaveBeenCalled());
  const [title, warning, actions] = alert.mock.lastCall!;
  expect(title).toBe("Erase computer?");
  expect(warning).toContain("used by Atlas and Fern,");
  await act(async () => actions.find(({ text }: { text: string }) => text === "Erase").onPress());
  expect(erase).toHaveBeenCalledExactlyOnceWith({
    botId: "bot-1",
    expectedComputerId: "computer-2",
  });
});

it("says why no question opens, and which bot is in the way", async () => {
  statuses.mockRejectedValueOnce(new Error("No answer"));
  await press();
  await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith("No answer"));

  await press();
  erase.mockRejectedValueOnce(
    Object.assign(new Error("Computer is busy"), { data: { busyBotName: "Marlow" } }),
  );
  await vi.waitFor(() => expect(alert.mock.lastCall![0]).toBe("Erase computer?"));
  await act(async () => alert.mock.lastCall![2][1].onPress());
  await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith("Marlow is using it"));

  statuses.mockResolvedValue({ computerId: "computer-2" });
  await press();
  await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith("You can't erase this computer."));
});
