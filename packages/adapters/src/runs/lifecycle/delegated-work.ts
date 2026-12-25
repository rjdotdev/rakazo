import type { Actor } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  botMessageContext,
  HELPER_RESULT_TRIGGER,
  isQuietPeerUpdate,
  runStatusSources,
} from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { followUpAskers } from "../../cloud-agents/cloud-agent-service.js";

type Db = Pick<Prisma.TransactionClient, "run" | "message" | "cloudAgent">;

const agentSelect = {
  id: true,
  threadId: true,
  generation: true,
  wakeGeneration: true,
  operationKey: true,
  launchRequest: true,
} satisfies Prisma.CloudAgentSelect;

/** The run that asked for one round of a coding agent's work: the launch, or a follow-up. */
function askedBy(
  agent: Prisma.CloudAgentGetPayload<{ select: typeof agentSelect }>,
  generation: number,
): string | undefined {
  return generation === 0 ? agent.operationKey.split(":")[0] : followUpAskers(agent)[generation];
}

/** Runs, each with the run that handed it its work. */
async function runsWithSenders(db: Db, where: Prisma.RunWhereInput) {
  const runs = (
    await db.run.findMany({
      where,
      select: {
        id: true,
        botId: true,
        threadId: true,
        trigger: true,
        clientNonce: true,
        delegatedFromRunId: true,
        sourceMessage: { select: { id: true, blocks: true, clientNonce: true } },
      },
    })
  ).map((run) => ({
    ...run,
    received: run.sourceMessage && botMessageContext(storedMessageBlocks(run.sourceMessage)),
    // `spawn:<run>:...`, `cloud-agent-wake-run:<agent>:<generation>`
    key: run.clientNonce?.split(":") ?? [],
  }));
  const wakes = runs.filter((run) => run.trigger === "cloud_agent");
  const agents = wakes.length
    ? await db.cloudAgent.findMany({
        where: { id: { in: wakes.map((run) => run.key[1] ?? "") } },
        select: agentSelect,
      })
    : [];
  const sentIds = runs.flatMap((run) => run.received?.returnToMessageId ?? []);
  const sent = sentIds.length
    ? await db.message.findMany({
        where: { id: { in: sentIds } },
        select: { id: true, runId: true },
      })
    : [];
  const senderOf = (run: (typeof runs)[number]) => {
    if (run.delegatedFromRunId) return run.delegatedFromRunId;
    if (run.trigger === "spawn") return run.key[1];
    if (run.trigger === "cloud_agent") {
      const agent = agents.find(({ id }) => id === run.key[1]);
      return agent && askedBy(agent, Number(run.key[2]));
    }
    const handoff = run.sourceMessage?.clientNonce?.split(":");
    if (handoff?.[0] === "group-handoff") return handoff[1];
    return sent.find(({ id }) => id === run.received?.returnToMessageId)?.runId;
  };
  return runs.map((run) => ({
    id: run.id,
    botId: run.botId,
    threadId: run.threadId,
    fromBotId: run.received?.fromBotId,
    isUpdate: isQuietPeerUpdate(run.received?.intent),
    senderId: senderOf(run),
  }));
}

/** This person's unfinished runs in other chats and coding agents that this chat's runs handed on, at any depth. */
export async function findDelegatedWork(
  db: Db,
  actor: Pick<Actor, "spaceId" | "userId">,
  threadId: string,
) {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const runs = await runsWithSenders(db, {
    ...owner,
    threadId: { not: threadId },
    status: runStatusSources("cancelled"),
    OR: [
      {
        trigger: {
          in: [
            "bot_message",
            "cloud_agent",
            "spawn",
            BACKGROUND_HELPER_TRIGGER,
            HELPER_RESULT_TRIGGER,
          ],
        },
      },
      { trigger: "follow_up", sourceMessage: { clientNonce: { startsWith: "group-handoff:" } } },
    ],
  });
  const agents = (
    await db.cloudAgent.findMany({ where: { ...owner, status: "running" }, select: agentSelect })
  )
    // One that Stop already reached has given up its wake.
    .filter((agent) => agent.wakeGeneration < agent.generation)
    .map((agent) => ({ ...agent, senderId: askedBy(agent, agent.generation) }));

  // Read the runs behind them, one link further back each time.
  const known = new Map(runs.map((run) => [run.id, run]));
  let links: Array<{ senderId?: string | null }> = [...runs, ...agents];
  while (links.length) {
    const ids = links.flatMap(({ senderId }) =>
      senderId && !known.has(senderId) ? [senderId] : [],
    );
    const senders = ids.length ? await runsWithSenders(db, { ...owner, id: { in: ids } }) : [];
    for (const run of senders) known.set(run.id, run);
    links = senders;
  }

  const comesFromHere = (work: { senderId?: string | null }) => {
    let link: Partial<(typeof runs)[number]> = work;
    // Every link leads to an older run, so there are never more links than runs.
    for (let hop = 0; hop <= known.size; hop++) {
      const sender = known.get(link.senderId ?? "");
      if (!sender) return false;
      // An answer continues the work of the bot that asked, not of the bot that answered.
      const isAnswer = link.isUpdate && sender.fromBotId === link.botId;
      if (!isAnswer && sender.threadId === threadId) return true;
      link = sender;
    }
    return false;
  };
  return { runs: runs.filter(comesFromHere), agents: agents.filter(comesFromHere) };
}

/**
 * What Stop has to reach, with the chats it runs in locked under the caller's lock on this chat.
 * Handing work on locks the sender's chat, so once every chat found is locked nothing is added.
 */
export async function lockDelegatedWork(
  tx: Prisma.TransactionClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  threadId: string,
) {
  const locked = new Set([threadId]);
  for (;;) {
    const work = await findDelegatedWork(tx, actor, threadId);
    const found = new Set([...work.runs, ...work.agents].map((item) => item.threadId));
    const unlocked = [...found].filter((id) => !locked.has(id)).sort();
    if (!unlocked.length) return work;
    // This chat's own work goes on meanwhile, so a chat that stays busy may not hold Stop up.
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
    for (const id of unlocked) {
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${id} FOR UPDATE`;
      locked.add(id);
    }
  }
}

/** Whether Stop in this chat still has work elsewhere to reach. */
export async function hasDelegatedWork(...args: Parameters<typeof findDelegatedWork>) {
  const { runs, agents } = await findDelegatedWork(...args);
  return runs.length + agents.length > 0;
}
