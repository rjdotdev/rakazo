// @vitest-environment jsdom

import type { MessageBlock } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push }) }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Text: ({ children }: { children?: ReactNode }) => createElement("p", null, children),
  View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    actions,
    onPressAction,
  }: {
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title }) =>
      createElement(
        "button",
        { key: id, type: "button", onClick: () => onPressAction({ nativeEvent: { event: id } }) },
        title,
      ),
    ),
}));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("../../lib/api/api", () => ({ selectedSpaceId: () => "space-1" }));
vi.mock("../../lib/query/query", () => ({
  queryClient: { fetchQuery: async () => [] },
  rpcQuery: () => ({}),
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));

import { AskTitle } from "./AskTitle";

const container = document.createElement("div");
const root = createRoot(container);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  push.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("opens the rules that made the card ask: the bot's own, or the account's", async () => {
  const card: Extract<MessageBlock, { kind: "ask" }> = {
    kind: "ask",
    text: "Allow write file?",
    approvalEffectId: "effect",
    status: "pending",
    actions: [
      { id: "allow", label: "Allow once" },
      { id: "deny", label: "Deny" },
    ],
  };
  const openSettings = async (block: typeof card) => {
    await act(async () =>
      root.render(
        <AskTitle
          block={block}
          bot={{ id: "bot-1", name: "Milo" }}
          muted={false}
          textProps={{}}
          onAnswer={async () => undefined}
        />,
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    await act(flush);
  };
  await openSettings({ ...card, botRule: true });
  expect(push).toHaveBeenLastCalledWith({
    pathname: "/approvals",
    params: { spaceId: "space-1", botId: "bot-1", name: "Milo" },
  });
  await openSettings(card);
  expect(push).toHaveBeenLastCalledWith({ pathname: "/approvals", params: {} });
  await act(async () => root.unmount());
});
