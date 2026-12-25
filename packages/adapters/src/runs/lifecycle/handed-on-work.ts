import type { Actor } from "@rakazo/contracts";
import { isQuietPeerRequest, runStatusSources } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { conversationRunsWhere } from "@rakazo/db";
import { loadBotMessageContext } from "../../messaging/bot-messages.js";

/**
 * The person's unfinished runs in other chats that this chat's runs handed on, and the coding
 * agents those runs launched. Each names the run that sent it in its idempotency key.
 */
export async function handedOnWork(
  tx: Prisma.TransactionClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  threadId: string,
) {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const runs = (
    await tx.run.findMany({
      where: {
        ...owner,
        threadId: { not: threadId },
        status: runStatusSources("cancelled"),
        OR: [
          { trigger: "spawn" },
          { trigger: "bot_message" },
          {
            trigger: "follow_up",
            sourceMessage: { clientNonce: { startsWith: "group-handoff:" } },
          },
        ],
      },
      select: {
        id: true,
        threadId: true,
        trigger: true,
        clientNonce: true,
        sourceMessageId: true,
        sourceMessage: { select: { clientNonce: true } },
      },
    })
  ).map((run) => {
    const key = run.trigger === "spawn" ? run.clientNonce : run.sourceMessage?.clientNonce;
    return { ...run, senderId: key?.split(":")[1] ?? "" };
  });
  const agents = (
    await tx.cloudAgent.findMany({
      where: { ...owner, status: "running" },
      select: { id: true, operationKey: true, generation: true },
    })
  ).map((agent) => ({ ...agent, senderId: agent.operationKey.split(":")[0]! }));
  const senders = await tx.run.findMany({
    where: {
      id: { in: [...runs, ...agents].map((work) => work.senderId) },
      ...conversationRunsWhere(threadId),
    },
    select: { id: true },
  });
  const sentHere = (work: { senderId: string }) => senders.some((run) => run.id === work.senderId);
  const handedOn: typeof runs = [];
  for (const run of runs.filter(sentHere)) {
    // An answer wakes the other bot the same way, but its turn is that chat's own work.
    const message =
      run.trigger === "bot_message" && (await loadBotMessageContext(tx, run.sourceMessageId));
    if (!message || isQuietPeerRequest(message.intent, message.repliesToOwnRequest))
      handedOn.push(run);
  }
  return { runs: handedOn, agents: agents.filter(sentHere) };
}

export async function hasHandedOnWork(...args: Parameters<typeof handedOnWork>) {
  const { runs, agents } = await handedOnWork(...args);
  return runs.length + agents.length > 0;
}
