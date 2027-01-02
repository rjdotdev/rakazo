// @vitest-environment ctrl-dom

import type { RakazoDesktop } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DARWIN_WINDOW_CONTROLS_WIDTH_PX } from "../../../lib/platform/desktop";
import { SidebarHeader } from "./sidebar-header";

vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));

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
  delete window.rakazoDesktop;
  vi.unstubAllGlobals();
});

const noop = () => undefined;

function renderHeader(mini = false) {
  act(() =>
    root.render(
      <SidebarHeader
        mini={mini}
        createMenuOpen={false}
        setCreateMenuOpen={noop}
        activityMode={false}
        toggleActivityMode={noop}
        setBotsSidebarCollapsedPref={noop}
        bots={[]}
        setMobileSidebarOpen={noop}
        setPanel={noop}
        navigate={noop}
        openNewSection={noop}
        setNewSpaceOpen={noop}
        openAgentImport={noop}
        setCreateBotOpen={noop}
      />,
    ),
  );
  return host.firstElementChild!;
}

it.each([
  ["in a browser", undefined],
  ["with a native Windows frame", { platform: "win32", nativeWindowFrame: true } as RakazoDesktop],
] as const)("draws no window controls in the header %s", (_surface, desktop) => {
  window.rakazoDesktop = desktop;
  const header = renderHeader();
  const leadingActions = header.firstElementChild!;
  expect(leadingActions.children).toHaveLength(1);
  expect(leadingActions.firstElementChild?.getAttribute("aria-label")).toBe("Minimize bots");

  const miniHeader = renderHeader(true);
  expect(miniHeader.querySelector('div.app-drag[aria-hidden="true"]')).toBeNull();
  expect(miniHeader.querySelector('[aria-label="Close"]')).toBeNull();
});

it("clears the macOS traffic lights with the rail disabled", () => {
  window.rakazoDesktop = { platform: "darwin" } as RakazoDesktop;
  for (const mini of [false, true]) {
    const spacer = renderHeader(mini).querySelector<HTMLDivElement>(
      'div.app-drag[aria-hidden="true"]',
    );
    expect(spacer?.style.width).toBe(`${DARWIN_WINDOW_CONTROLS_WIDTH_PX}px`);
  }
});

it("shows frameless Linux controls with the rail disabled", () => {
  window.rakazoDesktop = { platform: "linux" } as RakazoDesktop;
  for (const mini of [false, true]) {
    const chrome = renderHeader(mini).querySelector("div.app-drag");
    const buttons = [...(chrome?.querySelectorAll("button") ?? [])];
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Close",
      "Minimize",
      "Fullscreen",
    ]);
  }
});
