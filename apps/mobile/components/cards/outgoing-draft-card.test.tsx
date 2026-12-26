// @vitest-environment jsdom
import type { MessageBlock } from "@rakazo/contracts";
import { notifyManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OutgoingDraftCard } from "./OutgoingDraftCard";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../../lib/api/api", () => ({
  rpc: mocks.rpc,
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async (spaceId: string | null = "space-1") => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: spaceId ? { "x-rakazo-space-id": spaceId } : {},
  }),
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/platform/open-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("../../lib/thread/thread-read-only", () => ({ useThreadReadOnly: () => false }));
vi.mock("../../lib/messages/message-presentation", () => ({ threadCardWidth: () => 300 }));
vi.mock("../../lib/native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    View,
    Pressable: View,
    Text: View,
    TextInput: ({ value }: { value: string }) => <textarea readOnly value={value} />,
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 400 }),
  };
});
notifyManager.setScheduler((callback) => callback());

const block: Extract<MessageBlock, { kind: "ask" }> = {
  kind: "ask",
  text: "Gmail",
  status: "pending",
  outgoingDraft: {
    source: "Gmail",
    keys: { to: "to", subject: "subject", body: "body", bcc: "bcc", signature: "sign" },
    values: { kind: "email", to: "sam@example.test", subject: "Q4", body: "Attached." },
    bcc: ["books@example.test"],
    signature: true,
  },
  emailContext: { signature: { text: "Kim" } },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("sends what the card shows, without the signature once it is removed", async () => {
  mocks.rpc.mockResolvedValue({});
  await act(async () =>
    root.render(
      <OutgoingDraftCard
        block={block}
        messageId="message"
        runId="run"
        target={{ botId: "bot" }}
        canAnswer
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(({ textContent }) => textContent === label);
  expect(container.textContent).toContain("Kim");
  await act(async () => button("Remove signature")!.click());
  expect(container.textContent).not.toContain("Kim");
  await act(async () => button("Send")!.click());
  const [, input] = mocks.rpc.mock.calls[0]!;
  expect(JSON.parse((input as { answer: string }).answer)).toEqual({
    outgoingDraft: block.outgoingDraft!.values,
    bcc: ["books@example.test"],
    signature: false,
  });
});
