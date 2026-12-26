import { PageEditBlock } from "@rakazo/contracts";
import type { Prisma } from "../database/client.js";
import { readMessageBlocks } from "./message-blocks.js";

/** Runs a turn may continue, one after another: helpers, their results and finished jobs. */
const MAX_STEPS = 16;

/**
 * The comments on a page that limit what a turn may change: those on the message that started it,
 * or that started the turn it continues. "unreadable" when that cannot be told.
 */
export async function turnPageEdit(
  client: Pick<Prisma.TransactionClient, "run">,
  runId: string,
): Promise<PageEditBlock | "unreadable" | null> {
  let id = runId;
  for (let step = 0; step < MAX_STEPS; step++) {
    const run = await client.run.findUnique({
      where: { id },
      select: {
        delegatedFromRunId: true,
        sourceMessage: { select: { id: true, blocks: true } },
      },
    });
    if (!run) return step ? "unreadable" : null;
    if (run.delegatedFromRunId) {
      id = run.delegatedFromRunId;
      continue;
    }
    if (!run.sourceMessage) return null;
    const { blocks, intact } = readMessageBlocks(run.sourceMessage);
    const block = blocks.find((item) => item.kind === "page_edit");
    if (!block) return intact ? null : "unreadable";
    return PageEditBlock.safeParse(block).data ?? "unreadable";
  }
  return "unreadable";
}

/** Ties a turn that a finished job wakes to the one that started it, when comments limit that. */
export async function pageEditLink(client: Pick<Prisma.TransactionClient, "run">, runId: string) {
  return (await turnPageEdit(client, runId)) ? { delegatedFromRunId: runId } : {};
}
