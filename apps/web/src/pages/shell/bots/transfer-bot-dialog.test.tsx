// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { SpaceMember } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({
  bots: {
    transferOwnership: vi.fn<(input: { botId: string; userId: string }) => Promise<{ ok: true }>>(),
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
  },
}));

vi.mock("../../../lib/query/rpc", () => ({
  rpc,
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
  selectedSpaceId: () => null,
}));

import { TransferBotDialog } from "./transfer-bot-dialog";

const grace: SpaceMember = {
  userId: "user-2",
  name: "Grace Hopper",
  email: "grace@example.com",
  role: "member",
} as SpaceMember;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!(found instanceof HTMLButtonElement)) throw new Error(`No ${label} button`);
  return found;
}

function isDisabled(element: HTMLButtonElement) {
  return element.disabled || element.getAttribute("aria-disabled") === "true";
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  rpc.bots.transferOwnership.mockReset();
  rpc.bots.transferOwnership.mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
});

async function renderDialog(onClose = vi.fn()) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <TransferBotDialog
          bot={{ id: "bot-1", name: "Ada", conversationMode: "shared" }}
          members={[grace]}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );
  });
  await act(flush);
  return onClose;
}

describe("TransferBotDialog", () => {
  it("hands the bot to the member chosen, and only once one is", async () => {
    const onClose = await renderDialog();
    const dialog = () => document.querySelector("[role='alertdialog']")?.textContent ?? "";
    expect(dialog()).toContain("Transfer Ada");
    expect(isDisabled(button("Transfer"))).toBe(true);

    await act(async () => document.querySelector<HTMLElement>("[role='combobox']")?.click());
    const option = [...document.querySelectorAll<HTMLElement>("[role='option']")].find((entry) =>
      entry.textContent?.includes("Grace Hopper"),
    );
    await act(async () => option?.click());
    expect(isDisabled(button("Transfer"))).toBe(false);
    expect(rpc.bots.transferOwnership).not.toHaveBeenCalled();

    await act(async () => button("Transfer").click());
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(rpc.bots.transferOwnership).toHaveBeenCalledTimes(1);
    expect(rpc.bots.transferOwnership.mock.calls[0]?.[0]).toEqual({
      botId: "bot-1",
      userId: "user-2",
    });
  });
});
