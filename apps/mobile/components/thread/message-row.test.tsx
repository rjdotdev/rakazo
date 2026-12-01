// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MobileMessage } from "../../lib/api/mobile-types";
import type { MessageRowActions } from "./message-row";
import { MessageRow } from "./message-row";

vi.mock("react-native", () => ({
  Platform: { OS: "ios", select: (options: { ios?: unknown }) => options.ios },
  Pressable: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-reanimated", () => ({
  default: { Text: "span" },
  useReducedMotion: () => true,
  ZoomIn: {},
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      String.raw({ raw: strings }, ...values),
  }),
}));
vi.mock("@rakazo/chat-ui/native", () => ({ markdownCodeBlocks: () => [] }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("../../lib/i18n/i18n", () => ({ useUiLocale: () => "en" }));
vi.mock("../../lib/messages/message-action-sheet", () => ({ presentMessageActionSheet: vi.fn() }));
vi.mock("../messages/message-action-menu", () => ({ presentMessageMenu: vi.fn() }));
vi.mock("../messages/message-context-menu", () => ({
  MessageContextMenu: ({
    actions,
    children,
  }: {
    actions: Array<{ id: string }>;
    children?: ReactNode;
  }) => <section data-menu={actions.map((action) => action.id).join(",")}>{children}</section>,
}));
vi.mock("./message-bubble", () => ({ MessageBubble: () => <p data-bubble="" /> }));
vi.mock("./reply-line", () => ({ ReplyLine: () => <q data-reply-line="" /> }));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("./time-separator", () => ({ TimeSeparator: () => null }));
vi.mock("./unread-divider", () => ({ UnreadDivider: () => null }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderRow(message: Partial<MobileMessage>) {
  const props = {
    message: {
      id: "m-1",
      seq: 2,
      role: "user",
      blocks: [],
      createdAt: new Date(0).toISOString(),
      ...message,
    } as MobileMessage,
    actions: {} as MessageRowActions,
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
    replyAuthor: "Helper",
    waitingForUser: false,
    inGroup: false,
    columnWidth: 400,
    enableJump: false,
    index: 0,
    selecting: false,
    selected: false,
  } satisfies ComponentProps<typeof MessageRow>;
  act(() => root.render(<MessageRow {...props} />));
}

it("keeps the message menu on a reply made only of quotes, around its quote lines", () => {
  renderRow({ replyToMessageId: "parent", replyQuote: "Selected excerpt" });
  const menu = container.querySelector("section[data-menu]");
  expect(menu?.getAttribute("data-menu")?.split(",")).toEqual(
    expect.arrayContaining(["reply", "unread"]),
  );
  expect(menu?.querySelector("q[data-reply-line]")).not.toBeNull();
  expect(container.querySelector("[data-bubble]")).toBeNull();
});
