// @vitest-environment jsdom
import type { ThreadMessage } from "@rakazo/contracts";
import { foldPeerReplies } from "@rakazo/core";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QUOTE_HIGHLIGHT_MS } from "../../../lib/chat/quote-highlight";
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

/** Opens a reply's resting stack of quotes into its row of cards, or folds it back. */
function openQuotes(replyId: string, open = true) {
  const toggle = container.querySelector<HTMLElement>(
    `[data-message-id="${replyId}"] [data-testid="quote-stack-toggle"]`,
  );
  if (toggle?.getAttribute("aria-expanded") === String(!open)) act(() => toggle.click());
}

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
  openQuotes("reply");
  const lines = quoteLines("reply");
  expect(lines.map((line) => line.textContent)).toEqual(["Alpha source", "Bravo source"]);
  // Who said each one sits on the card, apart from the quoted words.
  const labels = [
    ...container.querySelectorAll('[data-message-id="reply"] [data-testid="quote-card-label"]'),
  ].map((label) => label.textContent);
  expect(labels).toEqual(["Helper", "You"]);

  act(() => lines[0]?.click());
  // Each line names the passage it quotes, for the jump to show.
  expect(onJumpToMessage).toHaveBeenLastCalledWith("source-a", "Alpha source");
  act(() => lines[1]?.click());
  expect(onJumpToMessage).toHaveBeenLastCalledWith("source-b", "Bravo source");
  expect(onJumpToMessage).toHaveBeenCalledTimes(2);
});

it("leaves a further quote whose source is not loaded as plain text", () => {
  const { onJumpToMessage } = renderTranscript(quotedStack());
  openQuotes("reply");
  const extras = [
    ...container.querySelectorAll<HTMLElement>(
      '[data-message-id="reply"] [data-testid="reply-extra-preview"]',
    ),
  ];
  expect(extras.map((card) => card.textContent)).toEqual(["YouBravo source", "Charlie source"]);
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
  openQuotes("reply");
  const first = container.querySelector<HTMLElement>(
    '[data-message-id="reply"] [data-testid="reply-parent-preview"]',
  )!;
  expect(first.tagName).not.toBe("BUTTON");
  act(() => first.click());
  expect(onJumpToMessage).not.toHaveBeenCalled();
  const lines = quoteLines("reply");
  expect(lines).toHaveLength(1);
  act(() => lines[0]?.click());
  expect(onJumpToMessage).toHaveBeenCalledWith("source-b", "Bravo source");
});

it("makes each clickable quote line a labelled button the keyboard reaches", () => {
  renderTranscript(quotedStack());
  openQuotes("reply");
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

it("names no passage when a plain reply's preview is clicked", () => {
  const { onJumpToMessage } = renderTranscript([
    message("source-a", "bot", "Alpha source text"),
    message("reply", "user", "why?", {
      replyToMessageId: "source-a",
      replyPreview: { role: "bot", botId: BOT, text: "Alpha source text" },
    }),
  ]);
  const preview = container.querySelector<HTMLElement>(
    '[data-message-id="reply"] [data-testid="reply-parent-preview"]',
  )!;
  act(() => preview.click());
  expect(onJumpToMessage).toHaveBeenCalledOnce();
  expect(onJumpToMessage).toHaveBeenCalledWith("source-a");
});

describe("highlighting the quoted passage", () => {
  let registry: Map<string, { ranges: Range[] }>;

  class FakeHighlight {
    ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }

  function withHighlightApi() {
    registry = new Map();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { escape: CSS.escape.bind(CSS), highlights: registry });
  }

  const sourceRow = (id: string) => container.querySelector(`[data-message-id="${id}"]`)!;
  const rowFlashes = (id: string) =>
    animate.mock.contexts.filter((context) => context === sourceRow(id)).length;
  const passage = () => registry.get("rk-quote-jump")?.ranges.map((range) => range.toString());

  beforeEach(() => {
    vi.useFakeTimers();
    withHighlightApi();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lights only the quoted passage, not the whole row", () => {
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(passage()).toEqual(["Alpha source"]);
    expect(rowFlashes("source-a")).toBe(0);
    expect(animate).toHaveBeenCalledOnce();
    expect(animate.mock.contexts[0]).toBe(
      sourceRow("source-a").querySelector("[data-quote-message-id]"),
    );
    expect(sourceRow("source-a").querySelector("mark")).toBeNull();
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
  });

  /** Lays the transcript out 600px tall, with the quoted passage `top` px below its top. */
  function withPassageAt(top: number) {
    const scrollBy = vi.fn();
    const elementRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.scrollBy = scrollBy as unknown as HTMLElement["scrollBy"];
    HTMLElement.prototype.getBoundingClientRect = () => DOMRect.fromRect({ y: 0, height: 600 });
    Range.prototype.getBoundingClientRect = () => DOMRect.fromRect({ y: top, height: 20 });
    onTestFinished(() => {
      HTMLElement.prototype.getBoundingClientRect = elementRect;
      Reflect.deleteProperty(HTMLElement.prototype, "scrollBy");
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    });
    return scrollBy;
  }

  it("scrolls the passage into view when its row is taller than the transcript", () => {
    const scrollBy = withPassageAt(1500);
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 1510 - 300 });
    expect(scrollBy.mock.contexts[0]).toBe(scrollRef.current);
  });

  it("leaves the scroll alone when the passage is already in view", () => {
    const scrollBy = withPassageAt(200);
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("finds the passage in a message you sent", () => {
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-b", nonce: 1, quote: "Bravo source" },
    });
    expect(passage()).toEqual(["Bravo source"]);
    expect(rowFlashes("source-b")).toBe(0);
  });

  it("lights a passage in a reply whether its own quotes rest as a stack or are open", () => {
    const { props } = renderTranscript(quotedStack());
    openQuotes("reply", false);
    act(() =>
      root.render(
        <Transcript {...props} scrollRequest={{ messageId: "reply", nonce: 1, quote: "these" }} />,
      ),
    );
    expect(container.querySelector('[data-testid="quote-stack-front"]')).not.toBeNull();
    expect(passage()).toEqual(["these"]);

    openQuotes("reply");
    act(() =>
      root.render(
        <Transcript {...props} scrollRequest={{ messageId: "reply", nonce: 2, quote: "these" }} />,
      ),
    );
    expect(passage()).toEqual(["these"]);
    expect(rowFlashes("reply")).toBe(0);
  });

  it("flashes the whole row when the quote is a whole-message reply", () => {
    renderTranscript(quotedStack(), { scrollRequest: { messageId: "source-a", nonce: 1 } });
    expect(registry.size).toBe(0);
    expect(rowFlashes("source-a")).toBe(1);
  });

  it("flashes the whole row when the passage is no longer in the message", () => {
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "text the message never had" },
    });
    expect(registry.size).toBe(0);
    expect(rowFlashes("source-a")).toBe(1);
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("flashes the whole row in a browser without the highlight API", () => {
    vi.stubGlobal("CSS", { escape: CSS.escape.bind(CSS) });
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(rowFlashes("source-a")).toBe(1);
  });

  it("clears the passage after the flash time", () => {
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(passage()).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(QUOTE_HIGHLIGHT_MS);
    });
    expect(registry.has("rk-quote-jump")).toBe(false);
    expect(sourceRow("source-a").querySelector("[data-quote-jump]")).toBeNull();
  });

  it("clears the passage when the transcript unmounts", () => {
    renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(registry.has("rk-quote-jump")).toBe(true);
    act(() => root.unmount());
    expect(registry.has("rk-quote-jump")).toBe(false);
    root = createRoot(container);
  });

  it("clears the passage when another jump starts", () => {
    const { props } = renderTranscript(quotedStack(), {
      scrollRequest: { messageId: "source-a", nonce: 1, quote: "Alpha source" },
    });
    expect(passage()).toEqual(["Alpha source"]);
    // A whole-message jump elsewhere replaces it with a row flash.
    act(() =>
      root.render(<Transcript {...props} scrollRequest={{ messageId: "source-b", nonce: 2 }} />),
    );
    expect(registry.has("rk-quote-jump")).toBe(false);
    expect(rowFlashes("source-b")).toBe(1);
    // And a new quote jump swaps the passage.
    act(() =>
      root.render(
        <Transcript
          {...props}
          scrollRequest={{ messageId: "source-b", nonce: 3, quote: "Bravo source" }}
        />,
      ),
    );
    expect(passage()).toEqual(["Bravo source"]);
    expect(sourceRow("source-a").querySelector("[data-quote-jump]")).toBeNull();
  });
});
