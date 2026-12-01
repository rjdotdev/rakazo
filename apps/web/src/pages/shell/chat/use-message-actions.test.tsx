// @vitest-environment jsdom
import type { ThreadMessage } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMessageActions } from "./use-message-actions";

type Actions = ReturnType<typeof useMessageActions>;
let container: HTMLDivElement;
let root: Root;
let actions: Actions;
const addQuote = vi.fn();
const focusComposer = vi.fn(() => true);
const message = { id: "m-1" } as ThreadMessage;
const anchor = { node: document.body, rect: () => ({ top: 10, bottom: 30, left: 5, right: 45 }) };

function Harness({ quoteBlocked }: { quoteBlocked: boolean }) {
  actions = useMessageActions({
    activeId: "bot-1",
    groupId: undefined,
    replyToMessage: vi.fn(),
    addQuote,
    focusComposer,
    quoteBlocked,
    markBotUnread: vi.fn(),
    markGroupUnreadFrom: vi.fn(),
  });
  return null;
}

function mount(quoteBlocked = false) {
  act(() => root.render(<Harness quoteBlocked={quoteBlocked} />));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  addQuote.mockClear();
  focusComposer.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("quoteMessage", () => {
  it("hands the selection's anchor on and leaves the focus to the comment pill", () => {
    mount();

    actions.quoteMessage(message, "a span", anchor);

    expect(addQuote).toHaveBeenCalledExactlyOnceWith(message, "a span", anchor);
    expect(focusComposer).not.toHaveBeenCalled();
  });

  it("focuses the composer when there is no pill to ask for a comment", () => {
    mount();

    actions.quoteMessage(message, "a span");

    expect(addQuote).toHaveBeenCalledExactlyOnceWith(message, "a span", undefined);
    expect(focusComposer).toHaveBeenCalledOnce();
  });

  it("waits while something covers the chat", () => {
    mount(true);

    actions.quoteMessage(message, "a span", anchor);

    expect(addQuote).not.toHaveBeenCalled();
  });
});
