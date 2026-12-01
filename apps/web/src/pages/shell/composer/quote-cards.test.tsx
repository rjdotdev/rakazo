// @vitest-environment jsdom
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatFindBar } from "../chat/chat-find-bar";
import { QuoteCardsRow } from "./quote-cards";
import type { QuoteAnchor } from "./quote-comment-pill";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;
let onRemove: Mock<(index: number, from: "card" | "stack") => void>;
let onEdit: Mock<(index: number, anchor: QuoteAnchor) => void>;
let onCancel: Mock<() => void>;

const cards = [
  { id: "m-1:0", excerpt: "A first excerpt", comment: "why this one" },
  { id: "m-2:1", excerpt: "A second excerpt" },
];

function render(next = cards) {
  act(() =>
    root.render(
      <QuoteCardsRow cards={next} onRemove={onRemove} onEdit={onEdit} onCancel={onCancel} />,
    ),
  );
}

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `m-${index}:0`,
    excerpt: `Excerpt ${index}`,
  }));

const all = (testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onRemove = vi.fn<(index: number, from: "card" | "stack") => void>();
  onEdit = vi.fn<(index: number, anchor: QuoteAnchor) => void>();
  onCancel = vi.fn<() => void>();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("QuoteCardsRow", () => {
  it("lays every quote out as a card in one scrolling row", () => {
    render();

    const row = container.querySelector('[data-testid="quote-cards-row"]')!;
    expect(row.className).toContain("overflow-x-auto");
    expect(row.className).toContain("flex");
    expect(row.className).not.toContain("flex-wrap");
    // The row snaps card by card, so it reads as scrollable.
    expect(row.className).toContain("snap-x");
    expect(row.querySelectorAll('[data-testid="quote-card"]')).toHaveLength(2);
    expect(all("quote-card")[0]!.textContent).toContain("A first excerpt");
    expect(all("quote-card")[1]!.textContent).toContain("A second excerpt");
    for (const card of all("quote-card")) {
      expect(card.className).toContain("shrink-0");
      expect(card.className).toContain("snap-start");
    }
  });

  it("gives the row its own backdrop, so the transcript behind the composer does not show between cards", () => {
    render();

    const row = container.querySelector<HTMLElement>('[data-testid="quote-cards-row"]')!;
    expect(row.parentElement!.className).toContain("bg-background");
  });

  it("sizes the cards by the composer's width, so four fit", () => {
    render();

    const row = container.querySelector<HTMLElement>('[data-testid="quote-cards-row"]')!;
    expect(row.className).toContain("rk-quote-row");
    expect(row.parentElement!.className).toContain("rk-quote-row-frame");
  });

  it("shows the comment as a second line, only on the cards that have one", () => {
    render();

    const comments = all("quote-card-comment");
    expect(comments.map((comment) => comment.textContent)).toEqual(["why this one"]);
    expect(all("quote-card")[0]!.contains(comments[0]!)).toBe(true);
    expect(comments[0]!.className).toContain("truncate");
  });

  it("inks the quoted words above the comment on them", () => {
    render();

    expect(all("quote-card-text")[0]!.className).toContain("text-foreground");
    expect(all("quote-card-comment")[0]!.className).toContain("text-muted-foreground");
  });

  it("shows a quotation icon and clamps a long excerpt to two lines", () => {
    render([{ id: "m-1:0", excerpt: "word ".repeat(200).trim() }]);

    const card = all("quote-card")[0]!;
    expect(card.querySelector("svg")?.getAttribute("class")).toContain("lucide-text-quote");
    const line = all("quote-card-text")[0]!;
    expect(line.className).toContain("line-clamp-2");
    expect(line.textContent!.length).toBeLessThanOrEqual(200);
    expect(card.querySelector('[data-testid="quote-card-label"]')).toBeNull();
  });

  it("removes the quote whose x is pressed, by its place", () => {
    render();

    act(() => all("quote-card-remove")[1]!.click());

    expect(onRemove).toHaveBeenCalledExactlyOnceWith(1, "card");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("fades only a cut card's words, never its x or the row around it", () => {
    render();

    for (const card of all("quote-card")) {
      const remove = card.querySelector('[data-testid="quote-card-remove"]')!;
      expect(card.querySelector("button")!.className).toContain("rk-quote-card-fade");
      for (let node = remove.parentElement; node; node = node.parentElement) {
        expect(node.className).not.toMatch(/scroll-fade|rk-quote-card-fade/);
      }
    }
  });

  it("gives the x a 24px square to hit, not just its icon", () => {
    render();

    expect(all("quote-card-remove")[0]!.className).toContain("size-6");
  });

  it("labels each button for assistive technology and keeps them keyboard reachable", () => {
    render();

    const remove = all("quote-card-remove")[0]!;
    expect(remove.tagName).toBe("BUTTON");
    expect(remove.getAttribute("aria-label")).toBe("Remove quote: A first excerpt");
    expect(remove.tabIndex).toBe(0);
    const edit = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="quote-card"] button:not([data-testid="quote-card-remove"])',
    );
    expect(edit).toHaveLength(2);
    expect(edit[0]!.getAttribute("aria-label")).toBe("Edit comment on quote: A first excerpt");
    expect(edit[0]!.tabIndex).toBe(0);
  });

  it("draws a card's focus ring inside it, where the scrolling row cannot clip it", () => {
    render();

    const edit = container.querySelector<HTMLButtonElement>(
      '[data-testid="quote-card"] button:not([data-testid="quote-card-remove"])',
    )!;
    expect(edit.className).toContain("focus-visible:ring-inset");
    expect(edit.className).toContain("hover:bg-foreground/5");
  });

  it("reopens a card's comment on click, handing over where the card is", () => {
    render();

    const card = all("quote-card")[1]!.querySelector<HTMLButtonElement>("button")!;
    act(() => card.click());

    expect(onEdit).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ node: card }));
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("keeps up to four quotes in the row, where each keeps its x", () => {
    render(many(4));

    expect(container.querySelector('[data-testid="quote-stack"]')).toBeNull();
    expect(all("quote-card-remove")).toHaveLength(4);
  });

  it("rests five or more quotes as a stack that opens into the row", () => {
    render(many(5));

    expect(container.querySelector('[data-testid="quote-cards-row"]')).toBeNull();
    const toggle = container.querySelector<HTMLElement>('[data-testid="quote-stack-toggle"]')!;
    expect(toggle.getAttribute("aria-label")).toBe("Show all 5 quotes");
    expect(container.querySelector('[data-testid="quote-stack-front"]')!.textContent).toBe(
      "Excerpt 0",
    );

    act(() => toggle.click());

    expect(all("quote-card")).toHaveLength(5);
  });

  it("removes the front quote of a resting stack by its own x, without opening the stack", () => {
    render(many(5));

    const remove = all("quote-stack-remove");
    expect(remove).toHaveLength(1);
    expect(remove[0]!.tagName).toBe("BUTTON");
    expect(remove[0]!.className).toContain("size-6");
    expect(remove[0]!.getAttribute("aria-label")).toBe("Remove quote: Excerpt 0");
    expect(container.querySelector('[data-testid="quote-stack-front"]')!.contains(remove[0]!)).toBe(
      true,
    );

    act(() => remove[0]!.click());

    expect(onRemove).toHaveBeenCalledExactlyOnceWith(0, "stack");
    expect(container.querySelector('[data-testid="quote-cards-row"]')).toBeNull();
  });

  it("keeps focus on the front x while the stack still rests after a removal", () => {
    render(many(6));
    const remove = all("quote-stack-remove")[0]!;
    remove.focus();

    act(() => remove.click());
    render(many(6).slice(1));

    expect(document.activeElement).toBe(all("quote-stack-remove")[0]);
  });

  it("hands focus to the first card's x when removing the front quote leaves a row", () => {
    render(many(5));
    const remove = all("quote-stack-remove")[0]!;
    remove.focus();

    act(() => remove.click());
    render(many(5).slice(1));

    expect(document.activeElement).toBe(all("quote-card-remove")[0]);
  });

  it("keeps the stack resting when another quote is added", () => {
    render(many(5));

    render(many(6));

    expect(container.querySelector('[data-testid="quote-cards-row"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="quote-stack-toggle"]')!.getAttribute("aria-label"),
    ).toBe("Show all 6 quotes");
  });

  it("cancels the whole reply on Escape while the quotes rest as a stack", () => {
    render(many(5));

    act(
      () =>
        void window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
        ),
    );

    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("takes any number of quotes and never says a limit was reached", () => {
    render(many(8));
    act(() => container.querySelector<HTMLElement>('[data-testid="quote-stack-toggle"]')!.click());

    expect(all("quote-card")).toHaveLength(8);
    expect(container.querySelector('[data-testid="reply-stack-limit"]')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).not.toMatch(/up to \d+ quotes/i);
  });

  it("brings a newly added card into view, but not on the first render", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      render();
      expect(scrollIntoView).not.toHaveBeenCalled();

      render([...cards, { id: "m-3:2", excerpt: "A third excerpt" }]);
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(scrollIntoView.mock.contexts[0]).toBe(all("quote-card")[2]);

      render(cards);
      expect(scrollIntoView).toHaveBeenCalledOnce();
    } finally {
      // @ts-expect-error jsdom has no scrollIntoView to restore
      delete Element.prototype.scrollIntoView;
    }
  });

  it("cancels the whole reply on Escape unless something already handled it", () => {
    render();

    act(
      () =>
        void window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
        ),
    );
    expect(onCancel).toHaveBeenCalledOnce();

    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    act(() => void window.dispatchEvent(handled));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("leaves Escape to a find bar opened after the quotes", () => {
    render();
    const findHost = document.body.appendChild(document.createElement("div"));
    const findRoot = createRoot(findHost);
    const onCloseFind = vi.fn();
    act(() =>
      findRoot.render(
        <ChatFindBar scope={{ current: container }} inputRef={createRef()} onClose={onCloseFind} />,
      ),
    );
    const pressEscape = () =>
      act(
        () =>
          void window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
          ),
      );

    pressEscape();
    expect(onCloseFind).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();

    act(() => findRoot.unmount());
    findHost.remove();
    pressEscape();
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
