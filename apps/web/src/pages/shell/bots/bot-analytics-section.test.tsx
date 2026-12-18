// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { BotAnalytics } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../lib/query/rpc", () => {
  const rpc = {
    bots: { analytics: vi.fn(), setMinutesSaved: vi.fn(async () => ({ ok: true })) },
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});

import { rpc } from "../../../lib/query/rpc";
import { BotAnalyticsSection } from "./bot-analytics-section";

const stats = (overrides: Partial<BotAnalytics> = {}): BotAnalytics => ({
  days: 30,
  activeUsers: 3,
  newUsers: 1,
  messages: 120,
  completedRequests: 40,
  minutesPerRequest: null,
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotAnalyticsSection botId="bot-1" />
      </QueryClientProvider>,
    );
  });
  await act(flush);
}

function minutesInput() {
  return container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(rpc.bots.analytics).mockReset();
  vi.mocked(rpc.bots.setMinutesSaved).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

it("shows no hours until an estimate is set, then the formula and the saved result", async () => {
  vi.mocked(rpc.bots.analytics).mockResolvedValueOnce(stats());
  await render();
  expect(container.textContent).toContain("Active users3");
  expect(container.textContent).toContain("Hours saved—");
  expect(container.textContent).toContain("No time estimate yet");
  expect(container.querySelector('[data-testid="hours-saved-formula"]')).toBeNull();

  vi.mocked(rpc.bots.analytics).mockResolvedValue(stats({ minutesPerRequest: 15 }));
  const input = minutesInput();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "15");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = [...container.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
  await act(async () => save.click());
  await act(flush);
  expect(rpc.bots.setMinutesSaved).toHaveBeenCalledWith({ botId: "bot-1", minutes: 15 });
  expect(container.textContent).toContain("Hours saved10");
  expect(container.querySelector('[data-testid="hours-saved-formula"]')?.textContent).toBe(
    "40 completed requests × 15 min ÷ 60 = 10 h",
  );
});

it("rejects an out-of-range estimate and offers a retry when the read fails", async () => {
  vi.mocked(rpc.bots.analytics).mockRejectedValueOnce(new Error("boom"));
  await render();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  vi.mocked(rpc.bots.analytics).mockResolvedValue(stats());
  const retry = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Try again",
  )!;
  await act(async () => retry.click());
  await act(flush);
  const input = minutesInput();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "999");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = [...container.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
  expect(save.disabled).toBe(true);
});
