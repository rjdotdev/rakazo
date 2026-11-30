// @vitest-environment jsdom
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteCommentPill } from "./quote-comment-pill";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

const anchor = { top: 200, bottom: 220, left: 100, width: 80 };
let container: HTMLDivElement;
let root: Root;
let onSubmit: Mock<(comment: string) => void>;
let onClose: Mock<() => void>;

function render(props: { initial?: string } = {}) {
  act(() =>
    root.render(
      <QuoteCommentPill anchor={anchor} onSubmit={onSubmit} onClose={onClose} {...props} />,
    ),
  );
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
  root = createRoot(container);
  onSubmit = vi.fn<(comment: string) => void>();
  onClose = vi.fn<() => void>();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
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

    act(() =>
      root.render(
        <QuoteCommentPill
          anchor={{ top: 0, bottom: 20, left: 100, width: 80 }}
          onSubmit={onSubmit}
          onClose={onClose}
        />,
      ),
    );
    expect(pill()!.className).not.toContain("-translate-y-full");
  });
});
