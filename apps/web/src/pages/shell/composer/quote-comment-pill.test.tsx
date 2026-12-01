// @vitest-environment jsdom
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteCommentPill, quoteAnchorOf } from "./quote-comment-pill";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

type Box = { top: number; bottom: number; left: number; right: number };
let anchorBox: Box;
let scrollerBox: Box;
let scroller: HTMLDivElement;
let quoted: HTMLSpanElement;
let container: HTMLDivElement;
let root: Root;
let onSubmit: Mock<(comment: string) => void>;
let onClose: Mock<() => void>;

function rectOf(box: () => Box) {
  return () => {
    const { top, bottom, left, right } = box();
    return { top, bottom, left, right, width: right - left, height: bottom - top } as DOMRect;
  };
}

function render(props: { initial?: string } = {}) {
  const anchor = quoteAnchorOf(quoted);
  act(() =>
    root.render(
      <QuoteCommentPill anchor={anchor} onSubmit={onSubmit} onClose={onClose} {...props} />,
    ),
  );
}

/** Moves the quoted words, as scrolling the transcript does, and lets the pill hear the scroll. */
function scrollTo(top: number) {
  anchorBox = { ...anchorBox, top, bottom: top + 20 };
  act(() => void scroller.dispatchEvent(new Event("scroll")));
}

const pill = () => document.querySelector<HTMLElement>('[data-testid="quote-comment-pill"]');
const input = () => pill()!.querySelector<HTMLInputElement>("input")!;
const arrow = () => pill()!.querySelector<HTMLButtonElement>("button")!;

function type(value: string) {
  const field = input();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void input().dispatchEvent(event));
  return event;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  // The quoted words sit in a scrolling transcript that shows 100 to 500 of the window.
  scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  quoted = document.createElement("span");
  scroller.append(quoted);
  document.body.append(scroller);
  anchorBox = { top: 200, bottom: 220, left: 100, right: 180 };
  scrollerBox = { top: 100, bottom: 500, left: 0, right: 1024 };
  quoted.getBoundingClientRect = rectOf(() => anchorBox);
  scroller.getBoundingClientRect = rectOf(() => scrollerBox);
  root = createRoot(container);
  onSubmit = vi.fn<(comment: string) => void>();
  onClose = vi.fn<() => void>();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  scroller.remove();
  vi.unstubAllGlobals();
});

describe("QuoteCommentPill", () => {
  it("offers an optional comment field and a labelled arrow, focused to type", () => {
    render();

    expect(input().placeholder).toBe("Add an optional comment…");
    expect(input().getAttribute("aria-label")).toBe("Add an optional comment…");
    expect(input().maxLength).toBe(REPLY_QUOTE_COMMENT_MAX_LENGTH);
    expect(arrow().getAttribute("aria-label")).toBe("Add comment");
    expect(document.activeElement).toBe(input());
  });

  it("rings the arrow when the keyboard reaches it", () => {
    render();

    expect(arrow().className).toContain("focus-visible:ring-2");
  });

  it("confirms the comment with Enter", () => {
    render();
    type("worth a look");

    const event = press("Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("worth a look");
    expect(event.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("confirms the comment with the arrow", () => {
    render();
    type("because");

    act(() => arrow().click());

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("because");
  });

  it("confirms an empty field as no comment", () => {
    render();

    press("Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("");
  });

  it("does not confirm while an input method is composing", () => {
    render();
    type("にほん");

    press("Enter", { isComposing: true });
    press("Enter", { keyCode: 229 });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("closes on Escape without confirming what was typed", () => {
    render();
    type("half a thou");

    const event = press("Escape");

    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    // The composer's own Escape (cancel the reply) must not also fire.
    expect(event.defaultPrevented).toBe(true);
  });

  it("closes on a click away, and not on a click inside", () => {
    render();

    act(() => void input().dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(onClose).not.toHaveBeenCalled();

    act(() => void document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("opens an existing comment for editing", () => {
    render({ initial: "first thought" });

    expect(input().value).toBe("first thought");
    type("second thought");
    press("Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("second thought");
  });

  it("stays out of the way until opened and leaves nothing behind once closed", () => {
    expect(pill()).toBeNull();
    render();
    expect(pill()).not.toBeNull();
    act(() => root.render(null));
    expect(pill()).toBeNull();
  });

  it("sits above the anchor with room, and below it without", () => {
    render();
    expect(pill()!.className).toContain("-translate-y-full");

    scrollTo(110);
    expect(pill()!.className).not.toContain("-translate-y-full");
    expect(pill()!.style.top).toBe("138px");
  });

  describe("staying on the quoted words", () => {
    it("moves with the words when the transcript scrolls", () => {
      render();
      expect(pill()!.style.top).toBe("192px");

      scrollTo(300);

      expect(pill()!.style.top).toBe("292px");
      expect(pill()!.style.visibility).not.toBe("hidden");
    });

    it("moves with the words when the window is resized", () => {
      render();
      anchorBox = { top: 260, bottom: 280, left: 400, right: 480 };

      act(() => void window.dispatchEvent(new Event("resize")));

      expect(pill()!.style.top).toBe("252px");
      expect(pill()!.style.left).toBe("440px");
    });

    it("moves with the words when the content around them reflows", () => {
      const observers: Array<() => void> = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            observers.push(callback);
          }
          observe() {}
          disconnect() {}
        },
      );
      render();
      anchorBox = { top: 350, bottom: 370, left: 100, right: 180 };

      act(() => {
        for (const callback of observers) callback();
      });

      expect(pill()!.style.top).toBe("342px");
    });

    it("hides while the words are scrolled out of view, and comes back with them", () => {
      render();
      act(() => input().blur());

      scrollTo(40);
      expect(pill()!.style.visibility).toBe("hidden");
      scrollTo(600);
      expect(pill()!.style.visibility).toBe("hidden");

      scrollTo(250);
      expect(pill()!.style.visibility).not.toBe("hidden");
      expect(pill()!.style.top).toBe("242px");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("stays open at the edge the words left by while it is being typed in", () => {
      render();
      type("still typing");

      scrollTo(-300);
      expect(pill()!.style.visibility).not.toBe("hidden");
      expect(pill()!.style.top).toBe("108px");
      expect(pill()!.className).not.toContain("-translate-y-full");

      scrollTo(900);
      expect(pill()!.style.top).toBe("492px");
      expect(pill()!.className).toContain("-translate-y-full");
      expect(input().value).toBe("still typing");
    });

    it("closes once the quoted message is gone", () => {
      render();

      quoted.remove();
      act(() => void scroller.dispatchEvent(new Event("scroll")));

      expect(onClose).toHaveBeenCalledOnce();
    });

    it("closes on Escape while focus is elsewhere", () => {
      render();
      act(() => input().blur());

      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      act(() => void document.body.dispatchEvent(event));

      expect(onClose).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(true);
    });
  });
});
