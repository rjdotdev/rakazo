import type { Bot, SpaceMember } from "@rakazo/contracts";
import { botTransferRecipients, memberLimits } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { lazyOverlay } from "../../../components/ErrorBoundary";
import { useSpaceQueries } from "../../../lib/query/query";

const TransferBotDialog = lazyOverlay(() =>
  import("./transfer-bot-dialog").then((module) => module.TransferBotDialog),
);

const NO_MEMBERS: SpaceMember[] = [];

/** Whether the viewer may give this bot away now, and the dialog that does it. */
export function useBotTransfer(bot: Bot, viewerId: string | undefined) {
  const queries = useSpaceQueries();
  const [open, setOpen] = useState(false);
  const canTransfer = Boolean(bot.canChangeConversationMode) && !bot.archivedAt;
  const membersQuery = useQuery({
    ...queries.spaces.members.list.queryOptions({ input: { spaceId: bot.spaceId } }),
    enabled: canTransfer,
  });
  const policyQuery = useQuery({
    ...queries.spacePolicy.get.queryOptions(),
    enabled: canTransfer,
  });
  // Nobody is offered until the Space's rules load: they may bar some members.
  const recipients =
    canTransfer && policyQuery.data && viewerId
      ? botTransferRecipients(membersQuery.data?.members ?? NO_MEMBERS, {
          ownerId: bot.ownerId,
          viewerId,
          botsLocked: memberLimits(policyQuery.data).botsLocked,
        })
      : NO_MEMBERS;
  return {
    offered: recipients.length > 0,
    start: () => setOpen(true),
    dialog: open ? (
      <Suspense fallback={null}>
        <TransferBotDialog bot={bot} members={recipients} onClose={() => setOpen(false)} />
      </Suspense>
    ) : null,
  };
}
