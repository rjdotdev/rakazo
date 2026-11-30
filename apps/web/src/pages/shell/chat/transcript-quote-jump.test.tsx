// @vitest-environment jsdom
import type { ThreadMessage } from "@rakazo/contracts";
import { foldPeerReplies } from "@rakazo/core";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../../lib/query/rpc";
import { Transcript } from "./transcript";

const stableT = (strings: TemplateStringsArray, ...values: unknown[]) =>
  String.raw(strings, ...values);

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: stableT }),
}));

vi.mock("../../../lib/query/rpc", () => ({ rpc: {} }));

const BOT = "bot-1";

let container: HTMLDivElement;
let root: Root;
let scrollRef: RefObject<HTMLDivElement | null>;
let seq = 0;
let reducedMotion = false;
let animate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  seq = 0;
  reducedMotion = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion") && reducedMotion,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
  animate = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  scrollRef = { current: container };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function message(
  id: string,
  role: ThreadMessage["role"],
  text: string,
  extra: Partial<ThreadMessage> = {},
): ThreadMessage {
  seq += 1;
  return {
    id,
    threadId: "thread",
    seq,
    role,
    ...(role === "bot" ? { botId: BOT } : {}),
    createdAt: "2026-11-11T12:00:00.000Z",
    blocks: text ? [{ kind: "text", text }] : [],
    ...extra,
  };
}

function renderTranscript(
  messages: ThreadMessage[],
  overrides: Partial<ComponentProps<typeof Transcript>> = {},
) {
  const onJumpToMessage = vi.fn();
  const props: ComponentProps<typeof Transcript> = {
    scrollRef,
    scrollRequest: null,
    onScrollRequestHandled: vi.fn(),
    followRequest: 0,
    callHoldsSpeaker: false,
    artifactTarget: { botId: BOT },
    meId: "viewer",
    transcript: foldPeerReplies(messages, { includePeerReceipts: true }),
    showToolActivity: false,
    olderCursor: null,
    unreadAfterSeq: null,
    loadingOlder: false,
    answerableAskIds: new Set<string>(),
    dismissableAskIds: new Set<string>(),
    running: false,
    workingBots: [],
    onLoadOlder: vi.fn(),
    onOpenBot: vi.fn(),
    onAnswer: vi.fn(),
    onReply: vi.fn(),
    onMarkUnread: vi.fn(),
    onQuote: vi.fn(),
    onReact: vi.fn(),
    onJumpToMessage,
    onOpenPeerMessages: vi.fn(),
    memberName: () => undefined,
    peerBot: () => ({ name: "Helper", color: "blue" }),
    onRefresh: vi.fn(),
    onBotChanged: vi.fn(),
    onAddRoutine: vi.fn(),
    voiceReady: false,
    speakingMessageId: null,
    onSpeak: vi.fn(),
    onOpenComputer: vi.fn(),
    onReleaseComputer: vi.fn(),
    rpc,
    ...overrides,
  };
  act(() => root.render(<Transcript {...props} />));
  return { onJumpToMessage, props };
}

const quoteLines = (replyId: string) => [
  ...container.querySelectorAll<HTMLElement>(
    `[data-message-id="${replyId}"] [data-testid="quote-jump"]`,
  ),
];

/** The page a stack of quotes was made from: two sources still loaded, one that is not. */
function quotedStack(extra: Partial<ThreadMessage> = {}) {
  return [
    message("source-a", "bot", "Alpha source text"),
    message("source-b", "user", "Bravo source text", { author: { id: "viewer", name: "Me" } }),
    message("reply", "user", "why these?", {
      replyToMessageId: "source-a",
      replyQuote: "Alpha source",
      replyPreview: { role: "bot", botId: BOT, text: "Alpha source text" },
      extraReplyQuotes: [
        { messageId: "source-b", role: "user", text: "Bravo source" },
        { messageId: "paged-out", role: "user", text: "Charlie source" },
      ],
      ...extra,
    }),
  ];
}

it("jumps to the message a quote came from when its line is clicked", () => {
  const { onJumpToMessage } = renderTranscript(quotedStack());
  const lines = quoteLines("reply");
  expect(lines.map((line) => line.textContent)).toEqual([
    "Helper: Alpha source",
    "You: Bravo source",
  ]);

  act(() => lines[0]?.click());
  expect(onJumpToMessage).toHaveBeenLastCalledWith("source-a");
  act(() => lines[1]?.click());
  expect(onJumpToMessage).toHaveBeenLastCalledWith("source-b");
  expect(onJumpToMessage).toHaveBeenCalledTimes(2);
});

it("leaves a further quote whose source is not loaded as plain text", () => {
  const { onJumpToMessage } = renderTranscript(quotedStack());
  const extras = [
    ...container.querySelectorAll<HTMLElement>(
      '[data-message-id="reply"] [data-testid="reply-extra-preview"]',
    ),
  ];
  expect(extras.map((line) => line.textContent)).toEqual([
    "↩ You: Bravo source",
    "↩ Charlie source",
  ]);
  const lost = extras[1]!;
  expect(lost.tagName).not.toBe("BUTTON");
  expect(lost.querySelector("button, [data-testid=quote-jump]")).toBeNull();
  expect(lost.closest("button")).toBeNull();
  act(() => lost.click());
  expect(onJumpToMessage).not.toHaveBeenCalled();
});

it("leaves a quote whose first source was deleted as plain text, and keeps the others clickable", () => {
  const { onJumpToMessage } = renderTranscript(
    quotedStack({ replyToMessageId: undefined, replyPreview: null }),
  );
  const first = container.querySelector<HTMLElement>(
    '[data-message-id="reply"] [data-testid="reply-parent-preview"]',
  )!;
  expect(first.tagName).not.toBe("BUTTON");
  act(() => first.click());
  expect(onJumpToMessage).not.toHaveBeenCalled();
  const lines = quoteLines("reply");
  expect(lines).toHaveLength(1);
  act(() => lines[0]?.click());
  expect(onJumpToMessage).toHaveBeenCalledWith("source-b");
});

it("makes each clickable quote line a labelled button the keyboard reaches", () => {
  renderTranscript(quotedStack());
  const buttons = quoteLines("reply").map((line) => line.closest("button")!);
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button.type).toBe("button");
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("aria-label")).toMatch(/^Jump to original message: /);
    expect(button.className).toContain("cursor-pointer");
    button.focus();
    expect(document.activeElement).toBe(button);
  }
  expect(buttons[1]?.getAttribute("aria-label")).toContain("Bravo source");
});

it("flashes the whole row the jump lands on, without marking its text", () => {
  const sources = quotedStack();
  renderTranscript(sources, { scrollRequest: { messageId: "source-b", nonce: 1 } });
  const row = container.querySelector('[data-message-id="source-b"]')!;
  expect(animate).toHaveBeenCalledOnce();
  expect(animate.mock.contexts[0]).toBe(row);
  const [frames, timing] = animate.mock.calls[0]!;
  expect(frames).toHaveLength(3);
  expect(timing).toEqual({ duration: 1200 });
  expect(row.querySelector("mark")).toBeNull();
});

it("holds the flash still instead of fading when the reader prefers less motion", () => {
  reducedMotion = true;
  renderTranscript(quotedStack(), { scrollRequest: { messageId: "source-a", nonce: 1 } });
  const [frames] = animate.mock.calls[0]!;
  expect(frames).toEqual([
    { backgroundColor: "var(--muted)" },
    { backgroundColor: "var(--muted)" },
  ]);
});
