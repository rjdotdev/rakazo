// @vitest-environment jsdom
import type { ConnectionCatalogItem } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectorDetail } from "./connector-detail";
import type { PluginConnections } from "./use-plugin-connections";

vi.mock("./parts", () => ({ ChatAppLink: () => null }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(statuses: string[], noAuth = false) {
  const item = {
    connectorId: "composio",
    slug: "gmail",
    name: "Gmail",
    logo: null,
    connected: true,
    noAuth,
  } as ConnectionCatalogItem;
  const connections = statuses.map((status, index) => ({
    id: `account-${index}`,
    connectorId: "composio",
    provider: "gmail",
    displayName: `Account ${index}`,
    status,
  }));
  const state = {
    connections,
    pending: null,
    tools: [],
    labelDrafts: {},
    revokeAccount: vi.fn(),
    uninstall: vi.fn(),
  };
  act(() =>
    root.render(
      <ConnectorDetail
        item={item}
        state={state as unknown as PluginConnections}
        onBack={vi.fn()}
      />,
    ),
  );
  return state;
}

function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (!button) throw new Error(`No ${label} button`);
  act(() => button.click());
}

it("asks before removing a signed-in account", () => {
  const state = render(["connected"]);
  click("Remove");
  click("Cancel");
  expect(state.revokeAccount).not.toHaveBeenCalled();
  click("Remove");
  click("Confirm removal");
  expect(state.revokeAccount).toHaveBeenCalledWith(state.connections[0]);
});

it("counts every account an uninstall removes before asking", () => {
  const state = render(["connected", "pending"]);
  click("Uninstall");
  expect(state.uninstall).not.toHaveBeenCalled();
  click("Remove 2 accounts");
  expect(state.uninstall).toHaveBeenCalledOnce();
});

it.each([
  ["a pending account", "pending", false],
  ["an app without sign-in", "connected", true],
])("removes %s at once", (_label, status, noAuth) => {
  const state = render([status], noAuth);
  click("Remove");
  click("Uninstall");
  expect(state.revokeAccount).toHaveBeenCalledOnce();
  expect(state.uninstall).toHaveBeenCalledOnce();
});
