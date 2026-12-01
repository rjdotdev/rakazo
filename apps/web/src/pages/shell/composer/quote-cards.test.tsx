// @vitest-environment jsdom
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatFindBar } from "../chat/chat-find-bar";
import type { QuoteCard } from "./quote-cards";
import { QuoteStrips, QuoteStripsFooter } from "./quote-cards";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;
let onRemove: Mock<(index: number) => void>;
let onSetComment: Mock<(index: number, comment: string) => void>;
let onCancel: Mock<() => void>;
let focusField: Mock<() => void>;

const cards: QuoteCard[] = [
  { id: "pick-1", excerpt: "A first excerpt", author: "Ada", comment: "why this one" },
  { id: "pick-2", excerpt: "A second excerpt", author: "You" },
];

function render(next: QuoteCard[] = cards) {
  act(() =>
    root.render(
      <QuoteStrips
        cards={next}
        onRemove={onRemove}
        onSetComment={onSetComment}
        onCancel={onCancel}
        focusField={focusField}
      />,
    ),
  );
}

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `pick-${index}`,
    excerpt: `Excerpt ${index}`,
  }));

const all = (testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

const editor = () => container.querySelector<HTMLTextAreaElement>("textarea");

function type(field: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function stubScrollIntoView() {
  const scrolled = vi.fn<(element: Element, options: unknown) => void>();
  Element.prototype.scrollIntoView = function (this: Element, options) {
    scrolled(this, options);
  };
  return scrolled;
}

function press(field: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void field.dispatchEvent(event));
  return event;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onRemove = vi.fn<(index: number) => void>();
  onSetComment = vi.fn<(index: number, comment: string) => void>();
  onCancel = vi.fn<() => void>();
  focusField = vi.fn<() => void>();
});
const jsdomScrollIntoView = Element.prototype.scrollIntoView;
afterEach(() => {
  Element.prototype.scrollIntoView = jsdomScrollIntoView;
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("QuoteStrips", () => {
  it("stacks every quote as a strip in a vertical list, first quote on top", () => {
    render();

    const list = container.querySelector('[data-testid="quote-strips"]')!;
    expect(list.tagName).toBe("UL");
    expect(list.className).toContain("flex-col");
    expect(list.className).not.toContain("overflow-x-auto");
    const strips = all("quote-strip");
    expect(strips).toHaveLength(2);
    for (const strip of strips) expect(strip.tagName).toBe("LI");
    expect(strips[0]!.textContent).toContain("A first excerpt");
    expect(strips[1]!.textContent).toContain("A second excerpt");
  });

  it("scrolls the strips inside a list capped near 40% of the window, with room for the focus ring", () => {
    render(many(7));

    const list = container.querySelector('[data-testid="quote-strips"]')!;
    expect(list.classList).toContain("max-h-[max(40dvh,9.5rem)]");
    expect(list.classList).toContain("overflow-y-auto");
    expect(list.classList).toContain("p-1");
    expect(list.classList).toContain("-m-1");
    expect(list.parentElement!.classList).not.toContain("overflow-y-auto");
  });

  it("scrolls a newly added strip into view", () => {
    const scrolled = stubScrollIntoView();
    render(many(3));
    expect(scrolled).not.toHaveBeenCalled();

    render(many(4));

    expect(scrolled).toHaveBeenCalledExactlyOnceWith(all("quote-strip")[3], { block: "nearest" });
  });

  it("keeps the strip being edited in view", () => {
    const scrolled = stubScrollIntoView();
    render(many(7));

    act(() => all("quote-strip-edit")[5]!.click());

    expect(scrolled).toHaveBeenLastCalledWith(all("quote-strip")[5], { block: "nearest" });
  });

  it("rounds each strip and its focus ring with the 12px radius", () => {
    render();

    for (const strip of all("quote-strip")) expect(strip.classList).toContain("rounded-lg");
    for (const edit of all("quote-strip-edit")) {
      expect(edit.classList).toContain("after:rounded-lg");
    }
  });

  it("heads each strip with who said it and the quote in curly quotes", () => {
    render();

    const header = all("quote-strip-quote")[0]!;
    expect(header.textContent).toBe("Ada: \u201cA first excerpt\u201d");
    expect(header.className).toContain("truncate");
  });

  it("shows the reply under its quote with a With reply tag, only on strips that have one", () => {
    render();

    const [first, second] = all("quote-strip");
    expect(first!.querySelector('[data-testid="quote-strip-reply"]')!.textContent).toBe(
      "why this one",
    );
    expect(first!.querySelector('[data-testid="quote-strip-tag"]')!.textContent).toBe("With reply");
    expect(first!.querySelector('[data-testid="quote-strip-reply"]')!.className).toContain(
      "line-clamp-2",
    );
    expect(second!.querySelector('[data-testid="quote-strip-reply"]')).toBeNull();
    expect(second!.querySelector('[data-testid="quote-strip-tag"]')).toBeNull();
  });

  it("removes the quote whose x is pressed, by its place", () => {
    render();

    act(() => all("quote-strip-remove")[1]!.click());

    expect(onRemove).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("gives the x a 24px square to hit and a name, and keeps it keyboard reachable", () => {
    render();

    const remove = all("quote-strip-remove")[0]!;
    expect(remove.tagName).toBe("BUTTON");
    expect(remove.className).toContain("size-6");
    expect(remove.getAttribute("aria-label")).toBe("Remove quote: A first excerpt");
    expect(remove.tabIndex).toBe(0);
  });

  it("hands focus to the next strip's x after a removal", () => {
    render(many(3));
    act(() => all("quote-strip-remove")[1]!.click());
    render(many(3).filter((_, index) => index !== 1));

    expect(document.activeElement).toBe(all("quote-strip-remove")[1]);
    expect(focusField).not.toHaveBeenCalled();
  });

  it("hands focus to the message field after removing the last strip", () => {
    render(many(3));
    act(() => all("quote-strip-remove")[2]!.click());
    render(many(2));

    expect(focusField).toHaveBeenCalledOnce();
  });

  it("turns a strip's reply into a field on click, filled with the reply", () => {
    render();

    const edit = all("quote-strip-edit")[0]!;
    expect(edit.tagName).toBe("BUTTON");
    expect(edit.getAttribute("aria-label")).toBe("Edit reply to quote: A first excerpt");
    act(() => edit.click());

    expect(editor()!.value).toBe("why this one");
    expect(document.activeElement).toBe(editor());
    expect(editor()!.getAttribute("placeholder")).toBe("Reply to this quote…");
    expect(all("quote-strip")[0]!.hasAttribute("data-editing")).toBe(true);
    expect(all("quote-strip")[1]!.hasAttribute("data-editing")).toBe(false);
  });

  it("saves the reply on Enter and hands the focus to the message field", () => {
    render();
    act(() => all("quote-strip-edit")[1]!.click());
    type(editor()!, "because");

    const enter = press(editor()!, "Enter");

    expect(enter.defaultPrevented).toBe(true);
    expect(onSetComment).toHaveBeenCalledExactlyOnceWith(1, "because");
    expect(editor()).toBeNull();
    expect(focusField).toHaveBeenCalledOnce();
  });

  it("keeps Shift+Enter for a new line", () => {
    render();
    act(() => all("quote-strip-edit")[1]!.click());

    const enter = press(editor()!, "Enter", { shiftKey: true });

    expect(enter.defaultPrevented).toBe(false);
    expect(onSetComment).not.toHaveBeenCalled();
    expect(editor()).not.toBeNull();
  });

  it("drops the reply when it is saved empty", () => {
    render();
    act(() => all("quote-strip-edit")[0]!.click());
    type(editor()!, "  ");

    press(editor()!, "Enter");

    expect(onSetComment).toHaveBeenCalledExactlyOnceWith(0, "");
  });

  it("leaves an unchanged reply alone, so the quote keeps its identity", () => {
    render();
    act(() => all("quote-strip-edit")[0]!.click());

    press(editor()!, "Enter");

    expect(onSetComment).not.toHaveBeenCalled();
  });

  it("saves the reply when the field loses focus", () => {
    render();
    act(() => all("quote-strip-edit")[1]!.click());
    type(editor()!, "on blur");

    act(() => editor()!.blur());

    expect(onSetComment).toHaveBeenCalledExactlyOnceWith(1, "on blur");
    expect(editor()).toBeNull();
  });

  it("keeps a reply at the length limit whole and cuts a longer paste in the field", () => {
    render();
    act(() => all("quote-strip-edit")[1]!.click());
    expect(editor()!.maxLength).toBe(REPLY_QUOTE_COMMENT_MAX_LENGTH);

    type(editor()!, "a".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH));
    expect(editor()!.value).toHaveLength(REPLY_QUOTE_COMMENT_MAX_LENGTH);
    type(editor()!, "b".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH + 100));
    expect(editor()!.value).toBe("b".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH));

    press(editor()!, "Enter");
    expect(onSetComment).toHaveBeenCalledExactlyOnceWith(
      1,
      "b".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH),
    );
  });

  it("cancels the edit on Escape without saving or dropping the quotes", () => {
    render();
    act(() => all("quote-strip-edit")[0]!.click());
    type(editor()!, "never mind");

    press(editor()!, "Escape");

    expect(editor()).toBeNull();
    expect(onSetComment).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(all("quote-strip-edit")[0]);
  });

  it("keeps a strip's open editor when the quotes ahead of it go", () => {
    render();
    act(() => all("quote-strip-edit")[1]!.click());
    type(editor()!, "unsent");
    const field = editor();

    render([cards[1]!]);

    expect(editor()).toBe(field);
    expect(editor()!.value).toBe("unsent");
    press(editor()!, "Enter");
    expect(onSetComment).toHaveBeenCalledExactlyOnceWith(0, "unsent");
  });

  it("counts the quotes and the replies", () => {
    act(() =>
      root.render(
        <QuoteStripsFooter
          cards={[...cards, { id: "pick-3", excerpt: "third", comment: "yes" }]}
        />,
      ),
    );

    expect(all("quote-strips-footer")[0]!.textContent).toBe(
      "3 quotes 2 with reply click a quote to edit its reply",
    );
  });

  it("leaves the reply count out when no quote has one", () => {
    act(() => root.render(<QuoteStripsFooter cards={many(1)} />));

    expect(all("quote-strips-footer")[0]!.textContent).toBe(
      "1 quote click a quote to edit its reply",
    );
  });

  it("takes any number of quotes and never says a limit was reached", () => {
    render(many(12));

    expect(all("quote-strip")).toHaveLength(12);
    expect(all("quote-strip-remove")).toHaveLength(12);
    expect(container.textContent).not.toMatch(/up to \d+/i);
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
