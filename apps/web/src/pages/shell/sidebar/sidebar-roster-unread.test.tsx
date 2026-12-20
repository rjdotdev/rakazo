// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { BotSection, Space, SpaceBot } from "@rakazo/contracts";
import { ContextMenu, TooltipProvider } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatMenuState } from "../chat/chat-context-menu";
import { SidebarRoster } from "./sidebar-roster";
import { countUnreadChats, sidebarGroupsForSpaces } from "./space-sidebar";

vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../lib/chat/preload-chats", () => ({
  useChatPreload: () => undefined,
}));
vi.mock("../../../lib/query/query", () => ({
  useQueryUserId: () => "user-1",
  useSpaceQueries: () => ({}),
}));
vi.mock("../../../lib/query/space-rpc", () => ({
  useSpaceRpc: () => ({}),
}));
vi.mock("../chat/chat-context-menu", () => ({
  ChatMenu: ({ children }: { children: ReactNode }) => <ContextMenu>{children}</ContextMenu>,
}));
vi.mock("../chat/use-redraw-at-midnight", () => ({
  useRedrawAtMidnight: () => undefined,
}));

function makeBot(id: string, name: string, unread: boolean, sectionId: string | null = null) {
  return {
    id,
    spaceId: "space-1",
    name,
    preview: "",
    pinned: false,
    sectionId,
    unread,
    snoozedUntil: null,
    updatedAt: "2026-12-20T10:00:00.000Z",
    status: "idle",
    color: "#333333",
    avatarSet: "classic",
  } as unknown as SpaceBot;
}

const sections: BotSection[] = [
  {
    id: "sec-1",
    name: "Projects",
    position: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  },
];
const noop = () => undefined;

function renderHarness(bots: SpaceBot[], opts?: { mini?: boolean; activeId?: string }) {
  const space: Space = {
    id: "space-1",
    name: "Personal",
    isDefault: true,
    hasContent: true,
    canRename: false,
    canDelete: false,
    bots,
    groups: [],
    botSections: sections,
    externalConversations: [],
  };
  const collapsed = new Set(["section:sec-1"]);
  const toggleSidebarSection = vi.fn();

  function Harness() {
    const [unreadOnly, setUnreadOnly] = useState(false);
    const groups = sidebarGroupsForSpaces(
      [space],
      "",
      { pinned: "Pinned", unassigned: "Unassigned" },
      Date.parse("2026-12-20T12:00:00Z"),
      { unreadOnly: opts?.mini ? false : unreadOnly },
    );
    const unreadCount = countUnreadChats(
      sidebarGroupsForSpaces([space], "", undefined, Date.parse("2026-12-20T12:00:00Z")),
    );
    return (
      <I18nProvider i18n={i18n}>
        <TooltipProvider delay={0}>
          <SidebarRoster
            mini={opts?.mini}
            inbox={{ options: [], selected: undefined, labels: new Map(), spaces: [space] }}
            setFilter={noop}
            unread={{ only: unreadOnly, set: setUnreadOnly, count: unreadCount }}
            sidebarGroups={groups}
            collapsedSidebarSections={collapsed}
            bootstrapMe={{ spaceId: "space-1" }}
            botSections={sections}
            spaces={[space]}
            rosterDropKey={null}
            setRosterDropKey={noop}
            rosterDropAction={() => null}
            applyRosterDrop={noop}
            openSpaceChat={noop}
            openSpaceSettings={noop}
            setRenameSectionTarget={noop}
            setDeleteSectionTarget={noop}
            toggleSidebarSection={toggleSidebarSection}
            inGroup={false}
            active={opts?.activeId ? { id: opts.activeId } : undefined}
            activeGroup={undefined}
            botsSidebarDensity="comfortable"
            dismissedRunErrorIds={new Set()}
            displayedRunError={null}
            draggedBotId={null}
            setDraggedBotId={noop}
            chatMenu={{} as ChatMenuState}
            reorderRosterBot={noop}
            activeSnapshot={null}
          />
        </TooltipProvider>
      </I18nProvider>
    );
  }

  return { Harness, toggleSidebarSection };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: noop,
      removeEventListener: noop,
    })),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("filters to unread chats, auto-expands collapsed sections, keeps active highlight, disables reorder, and toggles back", async () => {
  const { Harness, toggleSidebarSection } = renderHarness(
    [makeBot("read-1", "Read Alpha", false), makeBot("unread-1", "Unread Beta", true, "sec-1")],
    { activeId: "unread-1" },
  );

  await act(async () => root.render(<Harness />));

  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="sidebar-unread-filter"]')!;
  expect(toggle).toBeTruthy();
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(toggle.textContent).toContain("Unread");
  expect(toggle.textContent).toContain("1");
  expect(host.querySelector('[data-roster-bot-id="read-1"]')).toBeTruthy();
  expect(host.querySelector('[data-roster-bot-id="unread-1"]')).toBeNull();

  await act(async () => toggle.click());

  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector('[data-roster-bot-id="read-1"]')).toBeNull();
  const unreadRow = host.querySelector<HTMLButtonElement>('[data-roster-bot-id="unread-1"]')!;
  expect(unreadRow).toBeTruthy();
  expect(unreadRow.getAttribute("aria-current")).toBe("page");
  expect(unreadRow.draggable).toBe(false);
  expect(unreadRow.getAttribute("aria-keyshortcuts")).toBeNull();
  expect(toggleSidebarSection).not.toHaveBeenCalled();

  await act(async () => toggle.click());

  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('[data-roster-bot-id="read-1"]')).toBeTruthy();
  expect(host.querySelector('[data-roster-bot-id="unread-1"]')).toBeNull();
});

it("shows the empty state when no unread chats remain and resets via Show all", async () => {
  const { Harness } = renderHarness([makeBot("read-1", "Read Alpha", false)]);

  await act(async () => root.render(<Harness />));

  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="sidebar-unread-filter"]')!;
  await act(async () => toggle.click());

  const empty = host.querySelector('[data-testid="sidebar-unread-empty"]')!;
  expect(empty).toBeTruthy();
  expect(empty.textContent).toContain("No unread chats");
  expect(host.querySelector('[data-roster-bot-id="read-1"]')).toBeNull();

  const showAll = [...empty.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Show all",
  )!;
  await act(async () => showAll.click());

  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('[data-testid="sidebar-unread-empty"]')).toBeNull();
  expect(host.querySelector('[data-roster-bot-id="read-1"]')).toBeTruthy();
});

it("hides the unread toggle in mini mode", async () => {
  const { Harness } = renderHarness([makeBot("read-1", "Read Alpha", false)], { mini: true });

  await act(async () => root.render(<Harness />));

  expect(host.querySelector('[data-testid="sidebar-unread-filter"]')).toBeNull();
});
