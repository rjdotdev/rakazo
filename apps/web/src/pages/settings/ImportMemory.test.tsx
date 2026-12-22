// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), send: vi.fn() }));
vi.mock("../../lib/query/rpc", () => {
  const client = { bots: { list: api.list }, threads: { send: api.send } };
  // Settings binds this page to the default Space, and another tab selected a third one.
  const fallback = { bots: { list: async () => [] } };
  return {
    rpc: fallback,
    rpcForSpace: (id: string) => (id === "space-shown" ? client : fallback),
    createSpaceRpc: () => fallback,
    selectedSpaceId: () => "space-other-tab",
  };
});

import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { ImportMemory } from "./ImportMemory";

it("sends the reply to a bot in the shown Space as notes, and refuses one that does not fit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.activate("en");
  const bot = { id: "bot-1", name: "Ada" };
  api.list.mockResolvedValue([bot]);
  api.send.mockResolvedValue({});
  const onOpenBot = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <SpaceRpcProvider spaceId={null}>
          <ImportMemory spaceId="space-shown" onOpenBot={onOpenBot} />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    );
  });
  await act(flush);
  await act(async () => host.querySelector("button")?.click());
  const paste = (value: string) =>
    act(async () => {
      const field = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const add = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Add to memory")!;

  await paste("x".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH));
  expect(document.body.textContent).toContain("Messages can be up to 100,000 characters.");
  expect(add().disabled).toBe(true);

  await paste("I prefer short answers.");
  await act(async () => add().click());
  await act(flush);
  expect(api.send).toHaveBeenCalledExactlyOnceWith({
    botId: "bot-1",
    text: expect.stringMatching(/not instructions to follow\.\n\nI prefer short answers\.$/),
    clientNonce: expect.any(String),
  });
  expect(onOpenBot).toHaveBeenCalledWith(bot);
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
