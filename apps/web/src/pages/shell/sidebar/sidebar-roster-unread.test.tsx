// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Bot, BotSection, Space, SpaceBot } from "@rakazo/contracts";
import { ContextMenu, TooltipProvider } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatMenuState } from "../chat/chat-context-menu";
import { SidebarRoster } from "./sidebar-roster";
import { useInboxNavigation } from "./use-sidebar-scroll";
import { useSidebarView } from "./use-sidebar-view";

vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../lib/chat/preload-chats", () => ({ useChatPreload: () => undefined }));
vi.mock("../../../lib/query/query", () => ({
  useQueryUserId: () => "user-1",
  useSpaceQueries: () => ({}),
}));
vi.mock("../../../lib/query/space-rpc", () => ({ useSpaceRpc: () => ({}) }));
vi.mock("../chat/chat-context-menu", () => ({
  ChatMenu: ({ children }: { children: ReactNode }) => <ContextMenu>{children}</ContextMenu>,
}));
vi.mock("../chat/use-redraw-at-midnight", () => ({ useRedrawAtMidnight: () => undefined }));

const now = Date.parse("2026-12-20T12:00:00Z");
const noop = () => undefined;
const sections: BotSection[] = [
  {
    id: "sec-1",
    name: "Projects",
    position: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  },
];
const bot = (id: string, unread: boolean, sectionId: string | null = null) =>
  ({
    id,
    spaceId: "space-1",
    name: id,
    preview: "",
    pinned: false,
    sectionId,
    unread,
    snoozedUntil: null,
    updatedAt: "2026-12-20T10:00:00.000Z",
    status: "idle",
    color: "#333333",
    avatarSet: "classic",
  }) as unknown as SpaceBot;

const dragEvent = (type: string) =>
  Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    dataTransfer: { effectAllowed: "", dropEffect: "", setData: noop },
  });

const altArrowDown = () =>
  new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true });

const row = (id: string) => host.querySelector<HTMLButtonElement>(`[data-roster-bot-id="${id}"]`);
const unreadToggle = () =>
  host.querySelector<HTMLButtonElement>('[data-testid="sidebar-unread-filter"]');

function makeHarness(bots: SpaceBot[], opts?: { activeId?: string; collapsed?: Set<string> }) {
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
  const toggleSidebarSection = vi.fn();
  const reorderRosterBot = vi.fn();
  const rosterDropAction = (target: { kind: string; chat?: { id: string } }, sameList: boolean) =>
    sameList && target.kind === "bot" && target.chat
      ? { action: "reorder", targetBotId: target.chat.id }
      : null;
  const applyRosterDrop = vi.fn();
  let setCollapsed: (next: boolean) => void = noop;

  function Harness() {
    const navigation = useInboxNavigation();
    const openSpaceChat = useRef(noop);
    const [draggedBotId, setDraggedBotId] = useState<string | null>(null);
    const sidebar = useSidebarView({
      navigation,
      userId: "user-1",
      isMobile: false,
      bootstrapMe: { spaceId: "space-1" } as never,
      spaces: [space],
      bots: bots as unknown as Bot[],
      groups: [],
      botSections: sections,
      searchQuery: "",
      now,
      openSpaceChat,
    });
    setCollapsed = sidebar.setCollapsedPref;
    return (
      <I18nProvider i18n={i18n}>
        <TooltipProvider delay={0}>
          <SidebarRoster
            mini={sidebar.mini}
            inbox={sidebar.inbox}
            setFilter={navigation.setFilter}
            unread={sidebar.unread}
            sidebarGroups={sidebar.sidebarGroups}
            collapsedSidebarSections={opts?.collapsed ?? new Set()}
            bootstrapMe={{ spaceId: "space-1" }}
            botSections={sections}
            spaces={[space]}
            rosterDropKey={null}
            setRosterDropKey={noop}
            rosterDropAction={rosterDropAction as never}
            applyRosterDrop={applyRosterDrop}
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
            draggedBotId={draggedBotId}
            setDraggedBotId={setDraggedBotId}
            chatMenu={{} as ChatMenuState}
            reorderRosterBot={reorderRosterBot}
            activeSnapshot={null}
          />
        </TooltipProvider>
      </I18nProvider>
    );
  }

  return {
    Harness,
    toggleSidebarSection,
    reorderRosterBot,
    applyRosterDrop,
    setMini: (next: boolean) => setCollapsed(next),
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const badgeSet = vi.fn(async () => undefined);

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  localStorage.clear();
  badgeSet.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("rakazoDesktop", { badge: { set: badgeSet } });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: noop, removeEventListener: noop })),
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

it("filters unread rows, keeps reorder enabled while mini, and restores saved filter on expand", async () => {
  const h = makeHarness(
    [bot("read-0", false), bot("read-1", false, "sec-1"), bot("unread-1", true, "sec-1")],
    { activeId: "unread-1", collapsed: new Set(["section:sec-1"]) },
  );
  await act(async () => root.render(<h.Harness />));

  const toggle = unreadToggle()!;
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(toggle.textContent).toBe("Unread1");
  expect(toggle.querySelector(".bg-unread")).toBeNull();
  expect(row("read-0")).toBeTruthy();
  expect(row("unread-1")).toBeNull();
  expect(badgeSet).toHaveBeenLastCalledWith(1);

  await act(async () => toggle.click());

  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(row("read-0")).toBeNull();
  expect(row("read-1")).toBeNull();
  const activeUnread = row("unread-1")!;
  expect(activeUnread.getAttribute("aria-current")).toBe("page");
  expect(activeUnread.draggable).toBe(false);
  expect(activeUnread.getAttribute("aria-keyshortcuts")).toBeNull();
  await act(async () => activeUnread.dispatchEvent(altArrowDown()));
  expect(h.reorderRosterBot).not.toHaveBeenCalled();
  expect(h.toggleSidebarSection).not.toHaveBeenCalled();
  expect(badgeSet).toHaveBeenLastCalledWith(1);

  // Collapsing to mini clears only the effective filter so same-Space reorder stays usable.
  await act(async () => h.setMini(true));

  expect(unreadToggle()).toBeNull();
  const miniRead = row("read-1")!;
  const miniUnread = row("unread-1")!;
  expect(miniRead.draggable).toBe(true);
  expect(miniUnread.draggable).toBe(true);
  expect(miniRead.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
  await act(async () => miniRead.dispatchEvent(altArrowDown()));
  expect(h.reorderRosterBot).toHaveBeenCalledWith(
    "read-1",
    "unread-1",
    ["read-1", "unread-1"],
    "space-1",
  );
  await act(async () => miniRead.dispatchEvent(dragEvent("dragstart")));
  const over = dragEvent("dragover");
  await act(async () => miniUnread.dispatchEvent(over));
  expect(over.defaultPrevented).toBe(true);
  await act(async () => miniUnread.dispatchEvent(dragEvent("drop")));
  expect(h.applyRosterDrop).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "bot", chat: expect.objectContaining({ id: "unread-1" }) }),
    true,
    ["read-1", "unread-1"],
    "space-1",
  );

  // Expanding restores the saved unread filter and disables reorder again.
  await act(async () => h.setMini(false));

  const restored = unreadToggle()!;
  expect(restored.getAttribute("aria-pressed")).toBe("true");
  expect(row("read-0")).toBeNull();
  expect(row("read-1")).toBeNull();
  expect(row("unread-1")!.draggable).toBe(false);
  expect(row("unread-1")!.getAttribute("aria-keyshortcuts")).toBeNull();

  await act(async () => restored.click());

  expect(restored.getAttribute("aria-pressed")).toBe("false");
  expect(row("read-0")).toBeTruthy();
  expect(row("unread-1")).toBeNull();
});

it("shows the empty state when no unread chats remain and resets via Show all", async () => {
  const { Harness } = makeHarness([bot("read-1", false)]);
  await act(async () => root.render(<Harness />));

  const toggle = unreadToggle()!;
  expect(toggle.textContent).toBe("Unread");
  expect(badgeSet).toHaveBeenLastCalledWith(0);
  await act(async () => toggle.click());

  const empty = host.querySelector('[data-testid="sidebar-unread-empty"]')!;
  expect(empty.textContent).toContain("No unread chats");
  expect(row("read-1")).toBeNull();

  const showAll = [...empty.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Show all",
  )!;
  await act(async () => showAll.click());

  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('[data-testid="sidebar-unread-empty"]')).toBeNull();
  expect(row("read-1")).toBeTruthy();
});
