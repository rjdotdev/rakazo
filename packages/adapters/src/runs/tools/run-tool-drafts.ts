import { createHash } from "node:crypto";
import type { ComputerFile, ConnectorTool } from "@rakazo/adapter-kit";
import type { OutgoingDraft, OutgoingDraftFile } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import { outgoingDraftTarget } from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { connectorFileReader } from "./run-tools-files.js";
import { DRAFT_FILE_CHANGED } from "./run-tools-files.prompt.js";

const FILE_CHANGED =
  "An attached file changed, so this email was not sent. Check the new file and send again.";

/**
 * Adds to a draft's card what the call's arguments do not say: each attached file as it is now,
 * and a signature the mail tool adds. Files left out here keep the email on the full approval
 * card. Returns the call's error when a file could not be read, or that an approved email's files
 * are no longer the ones its card showed, which `card` then says. A failure here would leave an
 * approved email open for a later card to send, so then only stopping the run may throw.
 */
export async function readDraftFacts(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  tool: ConnectorTool | undefined,
  needsApproval: boolean,
): Promise<{ error: string } | "changed" | undefined> {
  const approved = call.applied?.effect.status === "approved";
  if (!approved && !(needsApproval && call.applied?.effect.status === "intended")) return undefined;
  if (!card.allowOutgoingDraft) return undefined;
  const shown = approved ? await shownDraft(ctx, call) : undefined;
  if (approved && !shown?.files) return undefined;
  const target = outgoingDraftTarget(card, call.args);
  if (!target || target.descriptor.kind === "post" || !target.descriptor.extras) return undefined;
  const { args, batch } = target;
  const { files: filesKey, signature: signatureKey } = target.descriptor.extras;
  if (signatureKey) {
    // The bot asked for it, or the tool's own schema says it is added unless turned off.
    const added =
      args[signatureKey] ??
      (shown
        ? shown.signature
        : onByDefault(
            batch
              ? await card.batch?.inputSchema?.(batch.operation, ctx.context.signal)
              : tool?.inputSchema,
            signatureKey,
          ));
    if (added) card.draftFacts = { signature: true };
  }
  const attached = filesKey ? args[filesKey] : undefined;
  const paths = Array.isArray(attached) ? attached : attached == null ? [] : [attached];
  // Only Composio's own connector uploads a file from the bot's computer.
  if (!paths.length || call.connectorCall.route?.connectorId !== "composio") return undefined;
  if (!paths.every(isComputerPath)) return undefined;
  const read = connectorFileReader(ctx, call);
  const files: OutgoingDraftFile[] = [];
  try {
    for (const path of paths) files.push(draftFile(await read(path)));
  } catch (error) {
    // A computer that fails to start stops the run, which then tries again.
    ctx.context.signal.throwIfAborted();
    // The upload reads it again and stops the send.
    if (approved) return undefined;
    return { error: error instanceof Error ? error.message : String(error) };
  }
  card.draftFacts = { ...card.draftFacts, files };
  const hashes = (list: OutgoingDraftFile[]) => list.map(({ hash }) => hash).join();
  if (!shown?.files || hashes(files) === hashes(shown.files)) return undefined;
  card.reviewReason = FILE_CHANGED;
  return "changed";
}

/** A changed file takes the approval back in the transaction that posts the new card. */
export async function takeBackApproval(
  tx: Prisma.TransactionClient,
  { id, status }: { id: string; status: string },
) {
  if (status === "approved")
    await tx.externalEffect.update({ where: { id, status }, data: { status: "intended" } });
}

/**
 * Reads the files a connector uploads. When the person approved a card that listed them, each has
 * to be the file the card showed, in the same order; any other stops the call before it sends.
 */
export function approvedFileReader(ctx: RunContext, call: ToolCall) {
  const read = connectorFileReader(ctx, call);
  let shown: ReturnType<typeof shownDraft> | undefined;
  let next = 0;
  return async (path: string): Promise<ComputerFile> => {
    shown ??= shownDraft(ctx, call);
    const files = (await shown)?.files;
    if (!files) return read(path);
    const expected = files[next++];
    const file = await bestEffort("read an approved email file", read(path));
    if (file && draftFile(file).hash === expected?.hash) return file;
    throw new Error(DRAFT_FILE_CHANGED);
  };
}

async function shownDraft(
  ctx: RunContext,
  call: ToolCall,
): Promise<Pick<OutgoingDraft, "files" | "signature"> | undefined> {
  const messages = await ctx.deps.prisma.message.findMany({
    where: { runId: ctx.runId, role: "bot" },
    orderBy: { seq: "desc" },
    select: { id: true, blocks: true },
  });
  for (const block of messages.flatMap(storedMessageBlocks)) {
    if (block.kind === "ask" && block.approvalEffectId === call.applied?.effect.id)
      return block.outgoingDraft;
  }
  // Approved on a card that cannot be found: no file matches an empty list, so nothing is sent.
  return call.applied?.effect.status === "approved" ? { files: [] } : undefined;
}

/** A schema that states no default leaves it unknown, and the card then says nothing. */
function onByDefault(schema: unknown, key: string): boolean {
  const properties = isRecord(schema) ? schema.properties : undefined;
  const property = isRecord(properties) ? properties[key] : undefined;
  return isRecord(property) && property.default === true;
}

const isComputerPath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !/^https?:\/\//i.test(value);

function draftFile({ name, content }: ComputerFile): OutgoingDraftFile {
  return {
    name: markHiddenCharacters(name),
    size: content.byteLength,
    hash: createHash("sha256").update(content).digest("hex"),
  };
}
