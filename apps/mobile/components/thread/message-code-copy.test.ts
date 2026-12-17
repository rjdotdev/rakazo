import { MESSAGE_REACTIONS } from "@rakazo/contracts";
import type { ComponentProps } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageActionProps } from "./message-bubble";

const mocks = vi.hoisted(() => ({
  setStringAsync: vi.fn(async (_text: string) => true),
  // Markdown extraction itself is covered by chat-ui's native parser tests.
  markdownCodeBlocks: vi.fn((_markdown: string): string[] => []),
  actionProps: undefined as MessageActionProps | undefined,
  os: "ios",
  gestures: true,
  onDoubleTap: undefined as (() => void) | undefined,
  menu: undefined as { id: string; subactions?: { id: string }[] }[] | undefined,
  onAction: undefined as ((id: string) => void) | undefined,
  presentMessageMenu: vi.fn(),
}));

vi.mock("react-native", () => ({
  ActionSheetIOS: {},
  Alert: { alert: vi.fn() },
  Platform: {
    get OS() {
      return mocks.os;
    },
    select: (options: { ios?: unknown }) => options.ios,
  },
  View: "div",
}));
vi.mock("react-native-reanimated", () => ({
  default: { Text: "span", View: "div" },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: (style: () => unknown) => style(),
  useReducedMotion: () => true,
  ZoomIn: {},
}));
vi.mock("../../lib/native/haptics", () => ({ hapticImpact: vi.fn(), hapticSelection: vi.fn() }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("@rakazo/chat-ui/native", () => ({ markdownCodeBlocks: mocks.markdownCodeBlocks }));
vi.mock("../../lib/notifications/live-notifications", () => ({ resumeLiveNotifications: vi.fn() }));
vi.mock("../../lib/api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../../lib/platform/app-version", () => ({
  reactionGesturesSupported: () => mocks.gestures,
}));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("../../lib/messages/message-action-sheet", () => ({ presentMessageActionSheet: vi.fn() }));
vi.mock("../messages/message-action-menu", () => ({
  presentMessageMenu: mocks.presentMessageMenu,
}));
vi.mock("../messages/message-context-menu", () => ({
  MessageContextMenu: ({
    children,
    onDoubleTap,
    actions,
    onAction,
  }: {
    children: unknown;
    onDoubleTap?: () => void;
    actions: { id: string; subactions?: { id: string }[] }[];
    onAction: (id: string) => void;
  }) => {
    mocks.onDoubleTap = onDoubleTap;
    mocks.menu = actions;
    mocks.onAction = onAction;
    return children;
  },
}));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("./reply-line", () => ({ ReplyLine: () => null }));
vi.mock("./time-separator", () => ({ TimeSeparator: () => null }));
vi.mock("./unread-divider", () => ({ UnreadDivider: () => null }));
// Capture the accessibility actions MessageRow hands its bubble.
vi.mock("./message-bubble", () => ({
  MessageBubble: ({ actionProps }: { actionProps: MessageActionProps }) => {
    mocks.actionProps = actionProps;
    return null;
  },
}));

import { MessageRow } from "./message-row";

type RowProps = ComponentProps<typeof MessageRow>;

function rowProps(blocks: unknown[], role: "bot" | "user", extra: object = {}) {
  return {
    message: { id: "message-1", role, createdAt: "2026-01-01T00:00:00.000Z", blocks },
    actions: {},
    bubbleBotId: "bot-1",
    showBotSenderName: false,
    bots: [],
    readOnly: false,
    onCall: false,
    canAnswer: false,
    canDismiss: false,
    highlighted: false,
    separator: false,
    headerAdjacent: false,
    unreadDivider: false,
    markedUnread: false,
    replyAuthor: "",
    waitingForUser: false,
    inGroup: false,
    columnWidth: 400,
    enableJump: false,
    index: 0,
    ...extra,
  } as unknown as RowProps;
}

function messageMenu(role: "bot" | "user", blocks: string[], markedUnread = false) {
  const text = blocks.map((code) => `\`\`\`\n${code}\n\`\`\``).join("\n\n");
  mocks.markdownCodeBlocks.mockReturnValue(blocks);
  mocks.actionProps = undefined;
  const props = rowProps([{ kind: "text", text }], role, { markedUnread });
  renderToStaticMarkup(createElement(MessageRow, props));
  const actionProps = mocks.actionProps as MessageActionProps | undefined;
  if (!actionProps?.accessibilityActions || !actionProps.onAccessibilityAction) {
    throw new Error("MessageRow did not pass accessibility actions to its bubble");
  }
  const { accessibilityActions, onAccessibilityAction } = actionProps;
  return {
    accessibilityActions,
    run: (actionName: string) =>
      onAccessibilityAction({ nativeEvent: { actionName } } as Parameters<
        typeof onAccessibilityAction
      >[0]),
    text,
  };
}

beforeEach(() => {
  mocks.setStringAsync.mockClear();
  mocks.markdownCodeBlocks.mockClear();
});

describe("MessageRow code copy accessibility action", () => {
  it("offers Copy code for a bot reply with one block and dispatches its exact text", () => {
    const code = "const a = 1;\n\n  return a;";
    const menu = messageMenu("bot", [code]);
    expect(mocks.markdownCodeBlocks).toHaveBeenCalledWith(menu.text);
    expect(menu.accessibilityActions).toContainEqual({ name: "copyCode", label: "Copy code" });
    menu.run("copyCode");
    expect(mocks.setStringAsync).toHaveBeenCalledExactlyOnceWith(code);
  });

  it.each([
    ["bot", ["first", "second"]],
    ["bot", []],
    ["user", ["first"]],
  ] as const)("omits Copy code for %s with %j", (role, blocks) => {
    const menu = messageMenu(role, [...blocks]);
    expect(menu.accessibilityActions.some((action) => action.name === "copyCode")).toBe(false);
    menu.run("copyCode");
    expect(mocks.setStringAsync).not.toHaveBeenCalled();
    if (role === "user") expect(mocks.markdownCodeBlocks).not.toHaveBeenCalled();
  });
});

it("hides the completed unread action while preserving code copy", () => {
  const available = messageMenu("bot", ["example"]);
  expect(available.accessibilityActions).toContainEqual({
    name: "unread",
    label: "Mark as unread",
  });
  const completed = messageMenu("bot", ["example"], true);
  expect(completed.accessibilityActions.some((action) => action.name === "unread")).toBe(false);
  expect(completed.accessibilityActions).toContainEqual({ name: "copyCode", label: "Copy code" });
});

describe("MessageRow reactions on a card", () => {
  const page = { kind: "page", pageId: "page-1", version: 1, title: "Plan" };

  it("opens the reactions menu when a card is held and reacts with the chosen emoji", () => {
    mocks.os = "android";
    mocks.actionProps = undefined;
    const react = vi.fn(async () => true);
    renderToStaticMarkup(
      createElement(MessageRow, rowProps([page], "bot", { actions: { react } })),
    );
    (mocks.actionProps as MessageActionProps | undefined)?.onLongPress?.({
      nativeEvent: { pageX: 10, pageY: 20 },
    } as never);
    const spec = mocks.presentMessageMenu.mock.lastCall?.[0];
    expect(spec.reactions.map((reaction: { emoji: string }) => reaction.emoji)).toEqual([
      ...MESSAGE_REACTIONS,
    ]);
    spec.reactions[1].onPress();
    expect(react).toHaveBeenCalledExactlyOnceWith(expect.anything(), MESSAGE_REACTIONS[1]);
    mocks.os = "ios";
  });

  it("shows the chosen emoji under the card and offers no reactions on a message that cannot take one", () => {
    const chosen = MESSAGE_REACTIONS[1]!;
    const shown = renderToStaticMarkup(
      createElement(
        MessageRow,
        rowProps([page], "bot", { messageReactions: new Map([[chosen, 1]]) }),
      ),
    );
    expect(shown).toContain(chosen);
    mocks.os = "android";
    renderToStaticMarkup(
      createElement(
        MessageRow,
        rowProps([page], "bot", {
          message: { id: "progress:1", role: "bot", blocks: [page] },
        }),
      ),
    );
    (mocks.actionProps as MessageActionProps | undefined)?.onLongPress?.({
      nativeEvent: { pageX: 0, pageY: 0 },
    } as never);
    expect(mocks.presentMessageMenu.mock.lastCall?.[0].reactions).toEqual([]);
    mocks.os = "ios";
  });
});

describe("MessageRow reactions on a card in the iOS menu", () => {
  const page = { kind: "page", pageId: "page-1", version: 1, title: "Plan" };
  const reactionIds = () =>
    mocks.menu
      ?.flatMap((entry) => entry.subactions ?? [])
      .map((entry) => entry.id)
      .filter((id) => id.startsWith("reaction:")) ?? [];

  it("lists the reactions and reacts with the chosen one", () => {
    const react = vi.fn(async () => true);
    renderToStaticMarkup(
      createElement(MessageRow, rowProps([page], "bot", { actions: { react } })),
    );
    expect(reactionIds()).toEqual(MESSAGE_REACTIONS.map((emoji) => `reaction:${emoji}`));
    mocks.onAction?.(`reaction:${MESSAGE_REACTIONS[1]}`);
    expect(react).toHaveBeenCalledExactlyOnceWith(expect.anything(), MESSAGE_REACTIONS[1]);
  });

  it("lists no reactions on a message that cannot take one", () => {
    renderToStaticMarkup(
      createElement(
        MessageRow,
        rowProps([page], "bot", { message: { id: "progress:1", role: "bot", blocks: [page] } }),
      ),
    );
    expect(reactionIds()).toEqual([]);
  });
});

describe("MessageRow double-tap like", () => {
  const text = [{ kind: "text", text: "Hello" }];

  it.each([
    [true, true],
    [false, false],
  ])("likes a card only on a supported app (supported: %s)", (supported, liked) => {
    mocks.gestures = supported;
    renderToStaticMarkup(createElement(MessageRow, rowProps([{ kind: "card", lines: [] }], "bot")));
    expect(Boolean(mocks.onDoubleTap)).toBe(liked);
    mocks.gestures = true;
  });

  it("keeps the double tap on plain messages for an older app", () => {
    mocks.gestures = false;
    const react = vi.fn(async () => true);
    renderToStaticMarkup(createElement(MessageRow, rowProps(text, "bot", { actions: { react } })));
    mocks.onDoubleTap?.();
    expect(react).toHaveBeenCalledExactlyOnceWith(expect.anything(), "👍");
    mocks.gestures = true;
  });
});
