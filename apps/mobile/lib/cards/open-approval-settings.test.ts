import type { MessageBlock } from "@rakazo/contracts";
import { router } from "expo-router";
import { expect, it, vi } from "vitest";

vi.mock("../api/api", () => ({ selectedSpaceId: () => "space-1" }));
vi.mock("../query/query", () => ({
  queryClient: { fetchQuery: async () => [] },
  rpcQuery: () => ({}),
}));

import { openApprovalSettings } from "./open-approval-settings";

it("opens the rules that made the card ask: the bot's own, or the account's", async () => {
  const card: Extract<MessageBlock, { kind: "ask" }> = { kind: "ask", text: "Allow write file?" };
  const bot = { id: "bot-1", name: "Milo" };
  await openApprovalSettings({ ...card, botRule: true }, bot);
  expect(vi.mocked(router.push)).toHaveBeenLastCalledWith({
    pathname: "/approvals",
    params: { spaceId: "space-1", botId: "bot-1", name: "Milo" },
  });
  await openApprovalSettings(card, bot);
  expect(vi.mocked(router.push)).toHaveBeenLastCalledWith({ pathname: "/approvals", params: {} });
});
