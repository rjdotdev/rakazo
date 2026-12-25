// @vitest-environment jsdom

import type { AskOrder } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spare = vi.hoisted(() => ({ updatedAt: "2026-12-01T00:00:00.000Z" }));
const visa = vi.hoisted(() => ({ updatedAt: "2026-12-01T00:00:00.000Z" }));
const vault = vi.hoisted(() => ({ fails: false }));
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityState,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
    onPress?: () => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-label": accessibilityLabel,
        "aria-pressed": accessibilityState?.selected ? "true" : "false",
        onClick: onPress,
      },
      children,
    ),
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  TextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
    onSubmitEditing,
  }: {
    accessibilityLabel?: string;
    value?: string;
    onChangeText?: (text: string) => void;
    onSubmitEditing?: () => void;
  }) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      value: value ?? "",
      onChange: (event: { target: { value: string } }) => onChangeText?.(event.target.value),
      onKeyDown: (event: { key: string }) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
    }),
  View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../../lib/native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }, label),
}));
vi.mock("../ui/menu-picker", () => ({
  MenuPicker: ({
    label,
    value,
    choices,
    onChange,
  }: {
    label: string;
    value: string;
    choices: { key: string; label: string }[];
    onChange: (key: string) => void;
  }) =>
    createElement(
      "div",
      { "data-menu": label, "data-value": value },
      choices.map((choice) =>
        createElement("a", { key: choice.key, onClick: () => onChange(choice.key) }, choice.label),
      ),
    ),
}));
vi.mock("../../lib/query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const item = { updatedAt: "2026-12-01T00:00:00.000Z", policy: "allow" };
  const card = (name: string, title: string, last4: string) => ({
    ...item,
    name,
    title,
    auth: { type: "card" },
    preview: { card: { brand: "Visa", last4, expMonth: 8, expYear: 2090 } },
  });
  const contact = (name: string, title: string, line1: string) => ({
    ...item,
    name,
    title,
    auth: { type: "contact" },
    preview: { contact: { line1 } },
  });
  return {
    queryClient: new QueryClient(),
    rpcQuery: (path: string) => ({
      queryKey: [path],
      retry: false,
      queryFn: async () => [
        ...(vault.fails ? await Promise.reject(new Error("offline")) : []),
        { ...card("visa", "Everyday", "4242"), updatedAt: visa.updatedAt },
        { ...card("spare", "Spare", "1111"), updatedAt: spare.updatedAt },
        contact("home", "Home", "1 First Street"),
        contact("office", "Office", "9 Work Road"),
      ],
    }),
  };
});

import { queryClient } from "../../lib/query/query";
import { AskActions } from "./AskActions";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("offers Always allow only when the approval card does", async () => {
  const actions = [
    { id: "allow", label: "Allow once" },
    { id: "always", label: "Always allow this tool" },
    { id: "deny", label: "Deny" },
  ];
  const show = (shown: typeof actions) =>
    act(async () =>
      root.render(<AskActions actions={shown} approval onAnswer={async () => undefined} />),
    );
  const labels = () => [...container.querySelectorAll("button")].map((item) => item.textContent);
  await show(actions);
  expect(labels()).toEqual(["Allow once", "Always allow this tool", "Deny"]);
  await show(actions.filter((action) => action.id !== "always"));
  expect(labels()).toEqual(["Allow once", "Deny"]);
});

it("pays with another saved card, or sends another address back to the bot", async () => {
  const onAnswer = vi.fn(async (_answer: unknown) => undefined);
  const order: AskOrder = {
    botId: "bot-1",
    site: "shop.example.test",
    card: { name: "visa", title: "Everyday" },
    shipTo: { name: "home", title: "Home", onPage: false },
  };
  await act(async () =>
    root.render(
      <AskActions
        actions={[
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ]}
        approval
        receipt={{ items: [], amount: "$20.00", amountSource: "page" }}
        order={order}
        onAnswer={onAnswer}
      />,
    ),
  );
  await vi.waitFor(() => expect(container.querySelectorAll("[data-menu]")).toHaveLength(2));
  const labels = () => [...container.querySelectorAll("button")].map((item) => item.textContent);
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>("button, a")]
        .find((item) => item.textContent === label)!
        .click(),
    );
  expect(labels()).toEqual(["Pay $20.00", "Cancel"]);
  expect(container.textContent).toContain("Address not found on the page");
  await press("Pay $20.00");
  await press("Spare · Visa ·· 1111");
  await press("Pay $20.00");
  await press("Office · 9 Work Road");
  expect(labels()).toEqual(["Update order", "Cancel"]);
  expect(container.textContent).not.toContain("Address not found on the page");
  await press("Update order");
  await press("Cancel");
  const card = { name: "spare", savedAt: "2026-12-01T00:00:00.000Z" };
  expect(onAnswer.mock.calls).toEqual([
    ["allow"],
    [JSON.stringify({ order: { card } })],
    [JSON.stringify({ order: { card, shipTo: "office" } })],
    ["deny"],
  ]);
});

it("says when the bot named no address, and picking one never pays", async () => {
  const onAnswer = vi.fn(async (_answer: unknown) => undefined);
  await act(async () =>
    root.render(
      <AskActions
        actions={[
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ]}
        approval
        receipt={{ items: [], amount: "$20.00", amountSource: "page" }}
        order={{ botId: "bot-1", site: "shop.example.test", shipToUnnamed: true }}
        onAnswer={onAnswer}
      />,
    ),
  );
  await vi.waitFor(() => expect(container.querySelectorAll("[data-menu]")).toHaveLength(1));
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>("button, a")]
        .find((item) => item.textContent === label)!
        .click(),
    );
  await press("Office · 9 Work Road");
  await press("Update order");
  await press("Not named by the bot");
  await press("Pay $20.00");
  expect(onAnswer.mock.calls).toEqual([
    [JSON.stringify({ order: { shipTo: "office" } })],
    ["allow"],
  ]);
});

it("sends one answer for two taps in one instant, and a refused pick as it is saved now", async () => {
  const onAnswer = vi.fn(async (_answer: unknown) => undefined);
  await act(async () =>
    root.render(
      <AskActions
        actions={[
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ]}
        approval
        receipt={{ items: [], amount: "$20.00", amountSource: "page" }}
        order={{
          botId: "bot-1",
          site: "shop.example.test",
          card: { name: "visa", title: "Everyday" },
        }}
        onAnswer={onAnswer}
      />,
    ),
  );
  await vi.waitFor(() => expect(container.querySelectorAll("[data-menu]")).toHaveLength(1));
  const tap = (label: string) =>
    [...container.querySelectorAll<HTMLElement>("button, a")]
      .find((item) => item.textContent === label)!
      .click();
  await act(async () => tap("Spare · Visa ·· 1111"));
  spare.updatedAt = "2026-12-02T00:00:00.000Z";
  onAnswer.mockRejectedValueOnce(new Error("This saved item was changed"));
  await act(async () => {
    tap("Pay $20.00");
    tap("Pay $20.00");
  });
  expect(onAnswer).toHaveBeenCalledTimes(1);
  await vi.waitFor(async () => {
    await act(async () => tap("Pay $20.00"));
    expect(onAnswer).toHaveBeenLastCalledWith(
      JSON.stringify({ order: { card: { name: "spare", savedAt: "2026-12-02T00:00:00.000Z" } } }),
    );
  });
});

it("says when saved items could not be read, and pays with the named card as it is saved now", async () => {
  const onAnswer = vi.fn(async (_answer: unknown) => undefined);
  queryClient.clear();
  vault.fails = true;
  await act(async () =>
    root.render(
      <AskActions
        actions={[
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ]}
        approval
        receipt={{ items: [], amount: "$20.00", amountSource: "page" }}
        order={{
          botId: "bot-1",
          site: "shop.example.test",
          card: { name: "visa", title: "Everyday" },
        }}
        onAnswer={onAnswer}
      />,
    ),
  );
  const tap = (label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>("button")]
        .find((item) => item.textContent === label)!
        .click(),
    );
  await vi.waitFor(() =>
    expect(container.textContent).toContain("Could not load your saved cards and addresses."),
  );
  vault.fails = false;
  await tap("Try again");
  await vi.waitFor(() => expect(container.querySelectorAll("[data-menu]")).toHaveLength(1));
  expect(container.textContent).not.toContain("Could not load");
  visa.updatedAt = "2026-12-02T00:00:00.000Z";
  onAnswer.mockRejectedValueOnce(new Error("refused"));
  await tap("Pay $20.00");
  expect(onAnswer).toHaveBeenLastCalledWith("allow");
  await vi.waitFor(async () => {
    await tap("Pay $20.00");
    expect(onAnswer).toHaveBeenLastCalledWith(
      JSON.stringify({ order: { card: { name: "visa", savedAt: visa.updatedAt } } }),
    );
  });
});

it("lists a question's options as rows and marks the chosen one", async () => {
  const onAnswer = vi.fn(async () => undefined);
  const actions = [
    { id: "research", label: "Research markets" },
    { id: "draft", label: "Draft emails" },
  ];
  await act(async () =>
    root.render(<AskActions actions={actions} approval={false} onAnswer={onAnswer} />),
  );
  const rows = () => [...container.querySelectorAll("button")];
  expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual([
    "Research markets",
    "Draft emails",
    "Something else",
  ]);
  await act(async () => rows()[1]?.click());
  expect(onAnswer).toHaveBeenCalledWith("draft");

  await act(async () =>
    root.render(
      <AskActions
        actions={actions}
        approval={false}
        disabled
        selectedAnswer="draft"
        onAnswer={onAnswer}
      />,
    ),
  );
  expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual(["Draft emails"]);
  expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["true"]);

  await act(async () =>
    root.render(
      <AskActions
        actions={actions}
        approval={false}
        disabled
        selectedAnswer="something typed in the chat"
        answerIsSeparate
        onAnswer={onAnswer}
      />,
    ),
  );
  expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
});

it("lets the user type a custom answer via Something else", async () => {
  const onAnswer = vi.fn(async () => undefined);
  const actions = [
    { id: "research", label: "Research markets" },
    { id: "draft", label: "Draft emails" },
  ];
  await act(async () =>
    root.render(<AskActions actions={actions} approval={false} onAnswer={onAnswer} />),
  );

  const other = container.querySelector<HTMLButtonElement>('button[aria-label="Something else"]');
  expect(other).not.toBeNull();
  await act(async () => other!.click());

  const input = container.querySelector<HTMLInputElement>('input[aria-label="Something else"]');
  expect(input).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "Track weekly metrics");
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
  expect(send).not.toBeNull();
  await act(async () => send!.click());

  expect(onAnswer).toHaveBeenCalledWith("Track weekly metrics");
});
