import type { RunTrigger } from "@rakazo/contracts";
import { PageEditBlock } from "@rakazo/contracts";
import { APP_CONNECTION_FOLLOW_UP_NONCE_PREFIX, MCP_CONNECTED_NONCE_PREFIX } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import { readMessageBlocks } from "./message-blocks.js";

/** Turns that may lead to one another before the first is given up on. */
const MAX_STEPS = 16;

type Client = Pick<
  Prisma.TransactionClient,
  "run" | "message" | "purchase" | "cloudAgent" | "externalEffect" | "phoneCall"
> &
  Partial<Pick<PrismaClient, "$queryRaw" | "$connect">>;

const RUN = {
  id: true,
  spaceId: true,
  userId: true,
  trigger: true,
  clientNonce: true,
  delegatedFromRunId: true,
  sourceMessage: { select: { id: true, blocks: true, clientNonce: true } },
} as const satisfies Prisma.RunSelect;
type Run = Prisma.RunGetPayload<{ select: typeof RUN }>;

/** The turn that led to a run: its id, null when nothing did, undefined when it cannot be found. */
type Origin = string | null | undefined;

/** Looks up what a key names after its prefix, up to the next colon. */
function named<T>(
  key: string | null | undefined,
  prefix: string,
  find: (name: string) => T,
): T | undefined {
  const name = key?.startsWith(prefix) ? key.slice(prefix.length).split(":")[0] : undefined;
  return name ? find(name) : undefined;
}
const itself = (name: string) => name;
/** A tool call's key starts with the run that made it. */
const caller = (operationKey: string | undefined) => named(operationKey, "", itself);

/** The turn that posted the card a connection follow-up answers. */
async function cardRun(client: Client, { clientNonce }: Run): Promise<Origin> {
  const card = (id: string) =>
    client.message.findUnique({ where: { id }, select: { runId: true } });
  const found =
    named(clientNonce, APP_CONNECTION_FOLLOW_UP_NONCE_PREFIX, card) ??
    named(clientNonce, MCP_CONNECTED_NONCE_PREFIX, card);
  return found ? (await found)?.runId : null;
}

const ownRequest = () => null;
const delegated = (_client: Client, run: Run) => run.delegatedFromRunId ?? undefined;

/** How each kind of turn leads back to the one that asked for it. */
export const TURN_ORIGINS: Record<
  RunTrigger,
  (client: Client, run: Run) => Origin | Promise<Origin>
> = {
  user: cardRun,
  follow_up: cardRun,
  helper: delegated,
  helper_result: delegated,
  spawn: (_client, run) => named(run.clientNonce, "spawn:", itself),
  // A bot of the same space gets the comments with the message; one of another person does not.
  bot_message: (_client, { sourceMessage }) =>
    named(sourceMessage?.clientNonce, "agent-message:", itself) ?? null,
  purchase: async (client, run) => {
    const select = { operationKey: true };
    const job = await named(run.clientNonce, "purchase-wake:", (id) =>
      client.purchase.findUnique({ where: { id }, select }),
    );
    return caller(job?.operationKey);
  },
  cloud_agent: async (client, run) => {
    const select = { operationKey: true };
    const job = await named(run.clientNonce, "cloud-agent-wake-run:", (id) =>
      client.cloudAgent.findUnique({ where: { id }, select }),
    );
    return caller(job?.operationKey);
  },
  media: async (client, run) => {
    const select = { runId: true };
    const job = await named(run.clientNonce, "media-wake:", (id) =>
      client.externalEffect.findUnique({ where: { id }, select }),
    );
    return job?.runId;
  },
  phone_call: async (client, run) => {
    const select = { runId: true };
    const job = await named(run.clientNonce, "phone-call-wake:", (id) =>
      client.phoneCall.findUnique({ where: { id }, select }),
    );
    return job?.runId;
  },
  routine: ownRequest,
  resume: ownRequest,
  reaction: ownRequest,
  call_end: ownRequest,
  skill: ownRequest,
  webhook: ownRequest,
  messaging: ownRequest,
  created: ownRequest,
  tickets: ownRequest,
};

/** Whether a turn answers a message from another person's connected bot. */
const isFromOutside = (run: Run) => run.trigger === "bot_message";

/**
 * The comments on a page that limit what a turn may change: those on the message that started it,
 * or that started a turn it goes back to. "unreadable" when that cannot be told.
 */
export async function turnPageEdit(
  client: Client,
  runId: string,
): Promise<PageEditBlock | "unreadable" | null> {
  const read = (id: string) => client.run.findUnique({ where: { id }, select: RUN });
  const first = await read(runId);
  if (!first) return null;

  async function limitOf(run: Run, steps: number): Promise<PageEditBlock | "unreadable" | null> {
    if (!steps) return "unreadable";
    // The source of a helper's turn is the card that shows it, not the request.
    if (run.sourceMessage && !run.delegatedFromRunId) {
      const { blocks, intact } = readMessageBlocks(run.sourceMessage);
      const block = blocks.find((item) => item.kind === "page_edit");
      if (block) {
        // Comments limit work for the person who wrote them, not that of someone they asked.
        const isTheirs = run.userId === first!.userId && run.spaceId === first!.spaceId;
        return isTheirs ? (PageEditBlock.safeParse(block).data ?? "unreadable") : null;
      }
      if (!intact) return "unreadable";
    }
    const origin =
      run.delegatedFromRunId ?? (await TURN_ORIGINS[run.trigger as RunTrigger](client, run));
    if (origin === null) return null;
    if (!origin) return "unreadable";
    const goOn = async () => {
      const before = await read(origin);
      return before ? limitOf(before, steps - 1) : "unreadable";
    };
    if (!isFromOutside(run)) return goOn();
    // From here on the rows belong to someone else's Space, until the way back to this one.
    const reason = "find the comments behind a connected agent's message";
    // A transaction keeps the settings it started with, and has no `$connect`.
    return client.$connect
      ? runAsSystem(reason, goOn)
      : runAsSystemInTransaction(client as Pick<PrismaClient, "$queryRaw">, reason, goOn);
  }
  return limitOf(first, MAX_STEPS);
}
