// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { deferred } from "@rakazo/core/test-async";
import { toast } from "@rakazo/ui-web";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";
import { ComputerErase } from "./ComputerErase";

const computer = vi.hoisted(() => ({
  status: vi.fn(),
  erase: vi.fn(),
  homeVersions: vi.fn(),
}));
vi.mock("../../lib/query/rpc", () => {
  const rpc = { computer };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
    SPACE_SELECTED_EVENT: "space-selected",
  };
});

const status = { computerId: "computer-1", eraseBots: ["Atlas", "Scout"] };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(() => {
  i18n.activate("en");
  host = document.body.appendChild(document.createElement("div"));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host, client);
  computer.status.mockReset().mockResolvedValue(status);
  computer.erase.mockReset().mockResolvedValue(status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => root.unmount());
  host.remove();
});

const dialog = () => document.querySelector('[role="alertdialog"]');
const click = (label: string, within: ParentNode = document) =>
  act(async () =>
    [...within.querySelectorAll("button")].find((button) => button.textContent === label)?.click(),
  );
const open = async () => {
  await act(async () => root.render(<ComputerErase botId="bot-1" />));
  await vi.waitFor(() => expect(host.querySelector("button")).not.toBeNull());
  await click("Erase computer", host);
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
};

it("offers nothing to someone who may not erase the computer", async () => {
  computer.status.mockResolvedValue({ computerId: "computer-1" });
  await act(async () => root.render(<ComputerErase botId="bot-1" />));
  await vi.waitFor(() => expect(computer.status).toHaveBeenCalled());
  expect(host.textContent).toBe("");
});

it("names every bot and starts on Cancel", async () => {
  await open();
  expect(dialog()?.textContent).toContain("used by Atlas and Scout,");
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
  await click("Cancel", dialog()!);
  expect(computer.erase).not.toHaveBeenCalled();
});

it("keeps the dialog open with the failure, then erases when pressed again", async () => {
  computer.erase.mockRejectedValueOnce(new Error("provider refused"));
  await open();
  await click("Erase", dialog()!);
  await vi.waitFor(() =>
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("provider refused"),
  );

  await click("Erase", dialog()!);
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(computer.erase).toHaveBeenCalledTimes(2);
  expect(computer.erase).toHaveBeenLastCalledWith({
    botId: "bot-1",
    expectedComputerId: "computer-1",
  });
});

it("asks about the computer it reads on the press, and a later status changes nothing", async () => {
  const fresh = deferred<typeof status>();
  const moved = { computerId: "computer-2", eraseBots: ["Atlas", "Marlow"] };
  computer.status
    .mockResolvedValueOnce(status)
    .mockReturnValueOnce(fresh.promise)
    .mockResolvedValue(moved);
  await act(async () => root.render(<ComputerErase botId="bot-1" />));
  await vi.waitFor(() => expect(host.querySelector("button")).not.toBeNull());
  await click("Erase computer", host);
  expect(host.textContent).toContain("Checking…");
  expect(dialog()).toBeNull();
  await act(async () => fresh.resolve({ computerId: "computer-1", eraseBots: ["Fern"] }));
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("used by Fern,"));

  await act(async () => client.invalidateQueries());
  await vi.waitFor(() => expect(computer.status).toHaveBeenCalledTimes(3));
  expect(dialog()?.textContent).toContain("used by Fern,");
  await click("Erase", dialog()!);
  expect(computer.erase).toHaveBeenCalledExactlyOnceWith({
    botId: "bot-1",
    expectedComputerId: "computer-1",
  });
});

it("says why no question opens when it may no longer be erased or the read fails", async () => {
  const toastError = vi.spyOn(toast, "error");
  computer.status
    .mockResolvedValueOnce(status)
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue({ computerId: "computer-2" });
  await act(async () => root.render(<ComputerErase botId="bot-1" />));
  await vi.waitFor(() => expect(host.querySelector("button")).not.toBeNull());
  await click("Erase computer", host);
  await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith("Could not reach the server"));
  await click("Erase computer", host);
  await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith("You can't erase this computer."));
  expect(dialog()).toBeNull();
});

it("names the bot that is using the computer, and otherwise says what is left to do", async () => {
  computer.erase
    .mockRejectedValueOnce(
      Object.assign(new Error("Computer is busy"), { data: { busyBotName: "Marlow" } }),
    )
    .mockRejectedValueOnce(Object.assign(new Error("Internal server error"), { status: 500 }));
  await open();
  const failure = () => dialog()?.querySelector('[role="alert"]')?.textContent;
  await click("Erase", dialog()!);
  await vi.waitFor(() => expect(failure()).toBe("Marlow is using it"));
  await click("Erase", dialog()!);
  await vi.waitFor(() => expect(failure()).toBe("Could not erase everything. Try again."));
});
