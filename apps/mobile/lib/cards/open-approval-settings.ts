import type { MessageBlock } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { router } from "expo-router";
import { selectedSpaceId } from "../api/api";
import { queryClient, rpcQuery } from "../query/query";

/**
 * The card's answers save to the Space's own approvals when it keeps its own. A card the bot's own
 * rule asked for opens that bot's rules.
 */
export async function openApprovalSettings(
  block: Extract<MessageBlock, { kind: "ask" }>,
  bot: { id: string; name?: string },
) {
  const spaceId = selectedSpaceId();
  if (block.botRule) {
    router.push({
      pathname: "/approvals",
      params: { ...(spaceId && { spaceId }), botId: bot.id, name: bot.name },
    });
    return;
  }
  const overrides = await bestEffort(
    "read the Space's own settings",
    queryClient.fetchQuery(rpcQuery("spaceSettings/overrides")),
  );
  router.push({
    pathname: "/approvals",
    params: spaceId && overrides?.includes("confirmations") ? { spaceId } : {},
  });
}
