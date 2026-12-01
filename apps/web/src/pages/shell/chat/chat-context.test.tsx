// @vitest-environment jsdom
import type { ThreadMessage } from "@rakazo/contracts";
import { act, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpc } from "../../../lib/query/rpc";
import { useQuoteStackExpanded } from "../composer/quote-stack";
import { ComposerReplyPreview, ReplyLine, TimeSeparator, UnreadDivider } from "./chat-context";

vi.mock("../../../lib/query/rpc", () => ({ rpc: { artifacts: { get: vi.fn() } } }));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // Most cases here are about the cards in the open row; the resting stack has its own cases.
  act(() => root.render(<OpenStack id="reply" />));
});
function OpenStack({ id }: { id: string }) {
  const [, setExpanded] = useQuoteStackExpanded(id);
  useEffect(() => setExpanded(true), [setExpanded]);
  return null;
}
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const message: ThreadMessage = {
  id: "reply",
  threadId: "thread",
  seq: 1,
  role: "user",
  createdAt: new Date().toISOString(),
  blocks: [],
  replyToMessageId: "parent",
  replyPreview: { role: "bot", botId: "bot", text: "First line\nSecond line" },
};
/** What each quote card of a sent reply shows, in order. */
const cardList = () =>
  [...container.querySelectorAll('[data-testid="reply-quote-cards"] > li')].map((card) => ({
    label: card.querySelector('[data-testid="quote-card-label"]')?.textContent ?? null,
    text:
      card.querySelector('[data-testid="quote-jump"], [data-testid="quote-card-text"]')
        ?.textContent ?? null,
    comment: card.querySelector('[data-testid="reply-quote-comment"]')?.textContent ?? null,
    clickable: card.querySelector("button") !== null,
  }));
it("renders an unselectable semantic separator", () => {
  act(() =>
    root.render(
      <TimeSeparator createdAt={new Date(2026, 9, 6, 16, 5).toISOString()} locale="en-US" />,
    ),
  );
  expect(container.querySelector("h3")?.textContent).toContain("4:05 PM");
  expect(container.querySelector("h3")?.className).toContain("select-none");
});
it("marks new messages with a visible New and a spoken New messages", () => {
  act(() => root.render(<UnreadDivider />));
  const divider = container.querySelector('[data-testid="unread-divider"]');
  expect(divider?.querySelector('[aria-hidden="true"]:not(.h-px)')?.textContent).toBe("New");
  expect(divider?.querySelector(".sr-only")?.textContent).toBe("New messages");
  expect(divider?.className).toContain("select-none");
  const label = divider?.querySelector(".sr-only")?.parentElement;
  expect(label?.className).toContain("text-unread");
  expect(label?.className).not.toContain("opacity-50");
  for (const line of divider?.querySelectorAll(".h-px") ?? [])
    expect(line.className).toContain("bg-unread");
});
it("avoids extra top spacing after a time separator", () => {
  act(() => root.render(<UnreadDivider afterSeparator />));
  expect(container.querySelector('[data-testid="unread-divider"]')?.className).toContain("pt-0");
});
it("shows a compact composer quote and dismisses it", () => {
  const onDismiss = vi.fn();
  act(() =>
    root.render(
      <ComposerReplyPreview
        author="Helper"
        text={"First line\nSecond line"}
        onDismiss={onDismiss}
      />,
    ),
  );
  expect(container.textContent).toBe("Helper: First line");
  act(() => container.querySelector("button")!.click());
  expect(onDismiss).toHaveBeenCalledOnce();
});
it("shows each quote as its own card and jumps to its message", () => {
  const onJump = vi.fn();
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          extraReplyQuotes: [
            { messageId: "second", role: "bot", botId: "bot-2", text: "Second\nspan" },
            { messageId: "third", role: "user", text: "Third span" },
          ],
        }}
        author="Helper"
        extraAuthor={(quote) => (quote.role === "user" ? "You" : "Other bot")}
        onJump={onJump}
      />,
    ),
  );
  expect(cardList()).toEqual([
    { label: "Helper", text: "First line", comment: null, clickable: true },
    { label: "Other bot", text: "Second span", comment: null, clickable: true },
    { label: "You", text: "Third span", comment: null, clickable: true },
  ]);
  act(() => container.querySelectorAll<HTMLButtonElement>("li > button")[2]!.click());
  expect(onJump).toHaveBeenCalledWith("third", "Third span");
});
it("removes one stacked quote with its own button while Escape cancels the whole reply", () => {
  const onDismiss = vi.fn();
  const onEscape = vi.fn();
  act(() =>
    root.render(
      <ComposerReplyPreview
        author="Helper"
        text="Quote"
        quote="Second span"
        dismissLabel="Remove quote"
        onDismiss={onDismiss}
        onEscape={onEscape}
      />,
    ),
  );
  act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  expect(onEscape).toHaveBeenCalledOnce();
  expect(onDismiss).not.toHaveBeenCalled();
  act(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Remove quote"]')!.click(),
  );
  expect(onDismiss).toHaveBeenCalledOnce();
});
it("leaves Escape to the first quote when a stacked one has no Escape handler", () => {
  const onDismiss = vi.fn();
  act(() =>
    root.render(
      <ComposerReplyPreview author="Helper" text="Quote" onDismiss={onDismiss} onEscape={null} />,
    ),
  );
  act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  expect(onDismiss).not.toHaveBeenCalled();
});
it("shows the stacked quotes of a reply that lost both its first target and its excerpt", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyToMessageId: undefined,
          replyPreview: undefined,
          extraReplyQuotes: [{ messageId: "second", role: "bot", text: "Kept span" }],
        }}
        author="Helper"
        extraAuthor={() => "Helper"}
      />,
    ),
  );
  expect(container.querySelector('[data-testid="reply-parent-preview"]')?.textContent).toBe(
    "Original message unavailable",
  );
  expect(cardList()).toEqual([
    { label: null, text: "Original message unavailable", comment: null, clickable: false },
    { label: "Helper", text: "Kept span", comment: null, clickable: true },
  ]);
});
it("names each stacked quote's author by its place, and no one it cannot tell", () => {
  const extraAuthor = vi.fn((_quote: unknown, index: number) =>
    index === 2 ? undefined : `Author ${index}`,
  );
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          extraReplyQuotes: [
            { messageId: "a", role: "user", text: "One" },
            { messageId: "b", role: "user", text: "Two" },
            { messageId: "c", role: "user", text: "Three" },
          ],
        }}
        author="Helper"
        extraAuthor={extraAuthor}
      />,
    ),
  );
  expect(cardList().map((card) => [card.label, card.text])).toEqual([
    ["Helper", "First line"],
    ["Author 0", "One"],
    ["Author 1", "Two"],
    [null, "Three"],
  ]);
});
it("navigates a one-line authoritative quote without a loaded parent", () => {
  const onJump = vi.fn();
  act(() => root.render(<ReplyLine message={message} author="Helper" onJump={onJump} />));
  expect(cardList()).toEqual([
    { label: "Helper", text: "First line", comment: null, clickable: true },
  ]);
  act(() => container.querySelector("button")!.click());
  expect(onJump).toHaveBeenCalledWith("parent");
});
it("hands the selected passage to the jump for a quote, and none for a whole-message reply", () => {
  const onJump = vi.fn();
  act(() =>
    root.render(
      <ReplyLine
        message={{ ...message, replyQuote: "First line\nwith more" }}
        author="Helper"
        onJump={onJump}
      />,
    ),
  );
  act(() => container.querySelector("button")!.click());
  expect(onJump).toHaveBeenCalledExactlyOnceWith("parent", "First line\nwith more");
  onJump.mockClear();
  act(() => root.render(<ReplyLine message={message} author="Helper" onJump={onJump} />));
  act(() => container.querySelector("button")!.click());
  expect(onJump).toHaveBeenCalledExactlyOnceWith("parent");
});
it("renders a deleted target as static unavailable text", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyToMessageId: undefined,
          replyQuote: "Old text",
          replyPreview: null,
        }}
        author="Helper"
      />,
    ),
  );
  expect(container.textContent).toBe("Original message unavailable");
  expect(container.querySelector("button")).toBeNull();
  expect(cardList()).toHaveLength(1);
});
it("keeps the stacked quotes of a reply whose first target was deleted", () => {
  const onJump = vi.fn();
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyToMessageId: undefined,
          replyQuote: "Old text",
          replyPreview: null,
          extraReplyQuotes: [{ messageId: "second", role: "user", text: "Still here" }],
        }}
        author="Helper"
        extraAuthor={() => "You"}
        onJump={onJump}
      />,
    ),
  );
  expect(container.querySelector('[data-testid="reply-parent-preview"]')?.textContent).toBe(
    "Original message unavailable",
  );
  const buttons = container.querySelectorAll<HTMLButtonElement>("li > button");
  expect(buttons).toHaveLength(1);
  expect(cardList().map((card) => card.text)).toEqual([
    "Original message unavailable",
    "Still here",
  ]);
  act(() => buttons[0]!.click());
  expect(onJump).toHaveBeenCalledWith("second", "Still here");
});

const comments = () =>
  [...container.querySelectorAll('[data-testid="reply-quote-comment"]')].map(
    (comment) => comment.textContent,
  );
it("shows the comment as the second line of its own card", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyQuote: "First span",
          replyQuoteComment: "why the first",
          extraReplyQuotes: [
            { messageId: "second", role: "user", text: "Second span", comment: "and the second" },
            { messageId: "third", role: "user", text: "Third span" },
          ],
        }}
        author="Helper"
        extraAuthor={() => "You"}
      />,
    ),
  );
  expect(comments()).toEqual(["why the first", "and the second"]);
  expect(cardList()).toEqual([
    { label: "Helper", text: "First span", comment: "why the first", clickable: true },
    { label: "You", text: "Second span", comment: "and the second", clickable: true },
    { label: "You", text: "Third span", comment: null, clickable: true },
  ]);
  // The comment is the card's own second line, not a separate row.
  const first = container.querySelector('[data-testid="reply-parent-preview"]')!;
  expect(first.querySelector('[data-testid="reply-quote-comment"]')).not.toBeNull();
});
it("shows no comment line for a legacy quote", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyQuote: "First span",
          extraReplyQuotes: [{ messageId: "second", role: "user", text: "Second span" }],
        }}
        author="Helper"
        extraAuthor={() => "You"}
      />,
    ),
  );
  expect(comments()).toEqual([]);
});
it("keeps every comment when the first target was deleted", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyToMessageId: undefined,
          replyQuote: "Old text",
          replyQuoteComment: "about the old text",
          replyPreview: null,
          extraReplyQuotes: [
            { messageId: "second", role: "user", text: "Still here", comment: "still relevant" },
          ],
        }}
        author="Helper"
        extraAuthor={() => "You"}
      />,
    ),
  );
  expect(cardList()).toEqual([
    {
      label: null,
      text: "Original message unavailable",
      comment: "about the old text",
      clickable: false,
    },
    { label: "You", text: "Still here", comment: "still relevant", clickable: true },
  ]);
});
it("keeps the quotes and comments of a reply that lost its first quote and target entirely", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          replyToMessageId: undefined,
          replyQuote: undefined,
          replyPreview: undefined,
          extraReplyQuotes: [
            { messageId: "second", role: "user", text: "Kept", comment: "kept too" },
          ],
        }}
        author="Helper"
        extraAuthor={() => "You"}
      />,
    ),
  );
  expect(container.querySelectorAll('[data-testid="reply-extra-preview"]')).toHaveLength(1);
  expect(comments()).toEqual(["kept too"]);
});

it("dismisses a composer reply with Escape, but not the Escape that ends an IME composition", () => {
  const onDismiss = vi.fn();
  act(() =>
    root.render(<ComposerReplyPreview author="Helper" text="Quote" onDismiss={onDismiss} />),
  );
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, ...composition });
    act(() => window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onDismiss).not.toHaveBeenCalled();
  act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("keeps internal peer receipt replies out of the transcript", () => {
  act(() =>
    root.render(
      <ReplyLine
        message={{
          ...message,
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "peer",
              fromBotName: "Researcher",
              text: "peer response",
              hop: 1,
            },
          ],
          replyPreview: { role: "bot", botId: "bot", text: "peer-exchange-alpha" },
        }}
        author="Bot"
      />,
    ),
  );
  expect(container.textContent).toBe("");
});

const photo = { kind: "image" as const, artifactId: "photo", mimeType: "image/png", name: "" };
it.each([
  [photo, "", "Photo", true],
  [photo, "Caption", "Caption", true],
  [
    { ...photo, kind: "file" as const, name: "notes.txt", mimeType: "text/plain" },
    "",
    "notes.txt",
    false,
  ],
])(
  "renders attachment labels and authenticated thumbnails in both reply views",
  async (attachment, text, label, image) => {
    vi.mocked(rpc.artifacts.get).mockResolvedValue({
      contentBase64: "AA==",
      mimeType: "image/png",
    } as never);
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: vi.fn() });
    await act(async () =>
      root.render(
        <ComposerReplyPreview
          author="You"
          text={text}
          attachment={attachment}
          target={{ groupId: "group" }}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain(`You: ${label}`);
    expect(container.querySelector("img")?.getAttribute("src") ?? null).toBe(
      image ? "blob:photo" : null,
    );
    await act(async () =>
      root.render(
        <ReplyLine
          message={{ ...message, replyPreview: { role: "user", text, attachment } }}
          author="You"
          target={{ botId: "bot" }}
        />,
      ),
    );
    expect(cardList()).toEqual([{ label: "You", text: label, comment: null, clickable: true }]);
    expect(container.querySelector("img")?.getAttribute("src") ?? null).toBe(
      image ? "blob:photo" : null,
    );
    if (image)
      expect(rpc.artifacts.get).toHaveBeenCalledWith({ botId: "bot", artifactId: "photo" });
  },
);
it("keeps image labels when fetching fails", async () => {
  vi.mocked(rpc.artifacts.get).mockRejectedValue(new Error("unavailable"));
  await act(async () =>
    root.render(
      <ReplyLine
        message={{ ...message, replyPreview: { role: "user", text: "", attachment: photo } }}
        author="You"
        target={{ botId: "bot" }}
      />,
    ),
  );
  expect(cardList().map((card) => [card.label, card.text])).toEqual([["You", "Photo"]]);
  expect(container.querySelector("img")).toBeNull();
});

it("prefers a selected excerpt over the photo caption in the composer", () => {
  act(() =>
    root.render(
      <ComposerReplyPreview
        author="You"
        quote={"selected\ntext"}
        text="Caption"
        attachment={photo}
        onDismiss={vi.fn()}
      />,
    ),
  );
  expect(container.textContent).toBe("You: selected text");
});

it("defers transcript thumbnails until near the viewport while the composer loads immediately", async () => {
  vi.mocked(rpc.artifacts.get)
    .mockClear()
    .mockResolvedValue({
      contentBase64: "AA==",
      mimeType: "image/png",
    } as never);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: vi.fn() });
  let onIntersection!: IntersectionObserverCallback;
  const observe = vi.fn();
  const disconnect = vi.fn();
  const observer = vi.fn(
    class {
      constructor(callback: IntersectionObserverCallback) {
        onIntersection = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("IntersectionObserver", observer);
  await act(async () =>
    root.render(
      <ReplyLine
        message={{ ...message, replyPreview: { role: "user", text: "", attachment: photo } }}
        author="You"
        target={{ botId: "bot" }}
      />,
    ),
  );
  expect(rpc.artifacts.get).not.toHaveBeenCalled();
  expect(observer).toHaveBeenCalledWith(expect.any(Function), { rootMargin: "320px" });
  expect(observe).toHaveBeenCalledOnce();
  act(() =>
    onIntersection(
      [{ isIntersecting: false }] as IntersectionObserverEntry[],
      {} as IntersectionObserver,
    ),
  );
  expect(rpc.artifacts.get).not.toHaveBeenCalled();
  await act(async () =>
    onIntersection(
      [{ isIntersecting: true }] as IntersectionObserverEntry[],
      {} as IntersectionObserver,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
  expect(disconnect).toHaveBeenCalled();
  vi.mocked(rpc.artifacts.get).mockClear();
  observer.mockClear();
  await act(async () =>
    root.render(
      <ComposerReplyPreview
        author="You"
        text=""
        attachment={photo}
        target={{ groupId: "group" }}
        onDismiss={vi.fn()}
      />,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  expect(observer).not.toHaveBeenCalled();
});
it("shows no quote on a message sent from an open page, even with its card not loaded", () => {
  const card = { role: "bot" as const, botId: "bot", text: "Q3 plan", page: true as const };
  act(() => root.render(<ReplyLine message={{ ...message, replyPreview: card }} author="Bot" />));
  expect(container.textContent).toBe("");
  // A reply picked on the card in the chat keeps its quote.
  act(() =>
    root.render(
      <ReplyLine
        message={{ ...message, replyPreview: card, replyQuote: "Q3 plan" }}
        author="Bot"
      />,
    ),
  );
  expect(container.textContent).toContain("Q3 plan");
});

describe("quote cards in a sent reply", () => {
  const quoted = {
    ...message,
    replyQuote: "Churn fell to 1.8 percent",
    replyQuoteComment: "is this the headline?",
    extraReplyQuotes: [
      { messageId: "second", role: "user" as const, text: "Second span", comment: "and this" },
    ],
  };
  const render = (props: Partial<Parameters<typeof ReplyLine>[0]> = {}) =>
    act(() =>
      root.render(
        <ReplyLine
          message={quoted}
          author="Helper"
          extraAuthor={() => "You"}
          onJump={vi.fn()}
          {...props}
        />,
      ),
    );

  it("rests two quotes as a stack that names the count, and opens it without jumping", () => {
    const onJump = vi.fn();
    render({ message: { ...quoted, id: "stacked-two" }, onJump });

    expect(container.querySelector('[data-testid="reply-quote-cards"]')).toBeNull();
    const toggle = container.querySelector<HTMLElement>('[data-testid="quote-stack-toggle"]')!;
    expect(toggle.getAttribute("aria-label")).toBe("Show all 2 quotes");
    const front = container.querySelector<HTMLElement>('[data-testid="quote-stack-front"]')!;
    expect(front.querySelector('[data-testid="quote-card-label"]')?.textContent).toBe("Helper");
    expect(front.textContent).toContain("Churn fell to 1.8 percent");
    expect(front.textContent).toContain("is this the headline?");
    expect(front.querySelector("button")).toBeNull();

    act(() => front.click());

    expect(onJump).not.toHaveBeenCalled();
    expect(cardList()).toHaveLength(2);
  });

  it("shows a reply of one quote as a plain card, with no stack", () => {
    render({ message: { ...quoted, extraReplyQuotes: [] } });

    expect(container.querySelector('[data-testid="quote-stack"]')).toBeNull();
    expect(cardList()).toHaveLength(1);
  });

  it("draws a card with a quotation icon, the label, the quoted words and the comment", () => {
    render();

    const [first] = container.querySelectorAll<HTMLElement>(
      '[data-testid="reply-quote-cards"] > li',
    );
    expect(first!.className).toContain("rounded-xl");
    expect(first!.className).toContain("border");
    const icon = first!.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("class")).toContain("lucide-text-quote");
    expect(first!.querySelector('[data-testid="quote-card-label"]')?.textContent).toBe("Helper");
    expect(first!.querySelector('[data-testid="quote-jump"]')?.textContent).toBe(
      "Churn fell to 1.8 percent",
    );
    expect(first!.querySelector('[data-testid="reply-quote-comment"]')?.textContent).toBe(
      "is this the headline?",
    );
    expect(container.textContent).not.toContain("↩");
  });

  it("clamps the quoted words to two lines and the comment to one", () => {
    render({ message: { ...quoted, replyQuote: "word ".repeat(100).trim() } });

    expect(container.querySelector('[data-testid="quote-jump"]')?.className).toContain(
      "line-clamp-2",
    );
    expect(container.querySelector('[data-testid="reply-quote-comment"]')?.className).toContain(
      "truncate",
    );
  });

  it("jumps from the card with the quoted words, and keeps the accessible name", () => {
    const onJump = vi.fn();
    render({ onJump });

    const cards = container.querySelectorAll<HTMLButtonElement>("li > button");
    expect(cards[0]!.getAttribute("aria-label")).toBe(
      "Jump to original message: Churn fell to 1.8 percent",
    );
    expect(cards[0]!.dataset.testid).toBe("reply-parent-preview");
    // Drawn inside the card, so the scrolling row cannot clip it.
    expect(cards[0]!.className).toContain("focus-visible:ring-inset");
    expect(cards[1]!.dataset.testid).toBe("reply-extra-preview");
    act(() => cards[1]!.click());
    expect(onJump).toHaveBeenCalledExactlyOnceWith("second", "Second span");
    act(() => cards[0]!.click());
    expect(onJump).toHaveBeenLastCalledWith("parent", "Churn fell to 1.8 percent");
  });

  it("keeps a card whose source is unavailable, with no button and no jump", () => {
    const onJump = vi.fn();
    render({ onJump, canJumpToExtra: () => false });

    const cards = cardList();
    expect(cards[1]).toEqual({
      label: "You",
      text: "Second span",
      comment: "and this",
      clickable: false,
    });
    const plain = container.querySelector<HTMLElement>('[data-testid="reply-extra-preview"]')!;
    expect(plain.tagName).not.toBe("BUTTON");
    expect(plain.className).not.toContain("cursor-pointer");
    act(() => plain.click());
    expect(onJump).not.toHaveBeenCalled();
  });

  it("lays many cards out as one sideways scrolling row", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      messageId: `m-${index}`,
      role: "user" as const,
      text: `Quote ${index}`,
    }));
    render({ message: { ...quoted, extraReplyQuotes: many } });

    const row = container.querySelector<HTMLElement>('[data-testid="reply-quote-cards"]')!;
    expect(row.tagName).toBe("UL");
    expect(row.className).toContain("overflow-x-auto");
    expect(row.className).toContain("snap-x");
    expect(row.className).not.toContain("flex-wrap");
    expect(row.querySelectorAll(":scope > li")).toHaveLength(9);
    for (const card of row.querySelectorAll(":scope > li")) {
      expect(card.className).toContain("shrink-0");
      expect(card.className).toContain("snap-start");
    }
  });

  it("fades each card by how much of it the row shows, never the row as a whole", () => {
    render({ canJumpToExtra: (_quote, index) => index > 0 });

    const row = container.querySelector<HTMLElement>('[data-testid="reply-quote-cards"]')!;
    // A mask on the row dims a card the row shows in full; each card's own fade cannot.
    expect(row.className).not.toContain("scroll-fade");
    for (const card of row.querySelectorAll(":scope > li")) {
      expect(card.firstElementChild!.className).toContain("rk-quote-card-fade");
    }
  });

  it("keeps a card from filling a narrow row of several, so the next one peeks in", () => {
    render();
    const row = () => container.querySelector<HTMLElement>('[data-testid="reply-quote-cards"]')!;
    expect(row().className).toContain("[&>li:not(:only-child)]:max-w-[calc(100%-2.5rem)]");
  });

  it("sizes an open row of several quotes by the bubble's full width, so four cards fit", () => {
    render();
    const frame = () => container.firstElementChild!;
    expect(frame().className).toContain("rk-quote-row-frame");
    expect(frame().querySelector('[data-testid="reply-quote-cards"]')!.className).toContain(
      "rk-quote-row",
    );

    render({ message: { ...quoted, extraReplyQuotes: [] } });
    expect(frame().className).not.toContain("rk-quote-row-frame");
  });

  it("lets the keyboard scroll a row that holds a card with no button", () => {
    render({ canJumpToExtra: () => false });
    const row = () => container.querySelector<HTMLElement>('[data-testid="reply-quote-cards"]')!;
    expect(row().tabIndex).toBe(0);

    // Cards that are buttons already scroll into view as focus reaches them.
    render();
    expect(row().hasAttribute("tabindex")).toBe(false);
  });

  it("right-aligns the row with the user's own bubble and left-aligns a bot's", () => {
    render();
    const row = () => container.querySelector('[data-testid="reply-quote-cards"]')!;
    expect(container.firstElementChild?.className).toContain("items-end");
    expect(container.firstElementChild?.contains(row())).toBe(true);

    render({ message: { ...quoted, role: "bot" } });
    expect(container.firstElementChild?.className).toContain("items-start");
  });

  it("draws the same card for a reply to a whole message", () => {
    render({ message: { ...message, replyQuote: undefined } });

    expect(cardList()).toEqual([
      { label: "Helper", text: "First line", comment: null, clickable: true },
    ]);
    expect(container.querySelector("li > button")?.getAttribute("aria-label")).toBe(
      "Jump to replied message: First line",
    );
  });
});
