// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";
import type { BotSettings } from "./bots/bot-panel";
import { ShellSidePanel } from "./side-panel";

const settings = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("./bots/bot-panel", () => ({
  BotSettings: (props: unknown) => {
    settings.props = props;
    return null;
  },
}));

it("reads what the bot's new computer offers after a switch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host, client);
  const active = { id: "bot-1", name: "Fern", computerMode: "dedicated" };
  const { status, homeVersions } = spaceQueries(null, null).computer;
  const input = { botId: active.id };
  const reads = [status.queryKey({ input }), homeVersions.queryKey({ input })];
  for (const read of reads) client.setQueryData(read, {} as never);
  const rpc = {
    bots: { setComputer: vi.fn(async () => active), update: vi.fn(async () => active) },
  };
  const props = {
    rpc,
    panel: "settings",
    active,
    bots: [active],
    groups: [],
    setBots: vi.fn(),
    refreshBots: async () => undefined,
    onCoversChat: () => undefined,
    onOverlays: () => undefined,
  } as unknown as ComponentProps<typeof ShellSidePanel>;
  await act(async () => root.render(<ShellSidePanel {...props} />));
  await vi.waitFor(() => expect(settings.props).not.toBeNull());

  const { onSave } = settings.props as ComponentProps<typeof BotSettings>;
  await act(() => onSave({ computerMode: "dedicated" }));
  for (const read of reads) expect(client.getQueryState(read)?.isInvalidated).toBe(false);
  await act(() => onSave({ computerMode: "team" }));
  for (const read of reads) expect(client.getQueryState(read)?.isInvalidated).toBe(true);
  await act(() => root.unmount());
  host.remove();
});
