import { createHash } from "node:crypto";
import type { ComputerFile, ConnectorTool } from "@rakazo/adapter-kit";
import type { OutgoingDraftFile } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { appendEventInTransaction, changeMessageBlocks, storedMessageBlocks } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import { outgoingDraftTarget, previewOutgoingDraft } from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { connectorFileReader } from "./run-tools-files.js";
import { DRAFT_FILE_CHANGED } from "./run-tools-files.prompt.js";

const DRAFT_FILES_MAX_BYTES = 50 * 1024 * 1024;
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
  const effect = call.applied?.effect;
  const approved = effect?.status === "approved";
  if (!approved && !(needsApproval && effect?.status === "intended")) return undefined;
  if (!card.allowOutgoingDraft) return undefined;
  const shown = approved ? await shownDraft(ctx, call) : undefined;
  if (approved && !shown?.files) return undefined;
  const target = outgoingDraftTarget(card, call.args);
  if (!target || target.descriptor.kind === "post" || !target.descriptor.extras) return undefined;
  const { args, batch, descriptor } = target;
  const { files: filesFrom, signature: signatureKey } = target.descriptor.extras;
  const { [filesFrom?.key ?? ""]: attached, ...others } = args;
  // Anything else the card cannot show keeps the full approval card, so nothing is read for it.
  if (!approved && !previewOutgoingDraft(descriptor, others, ctx.secrets, { signature: true }))
    return undefined;
  if (signatureKey) {
    const added =
      args[signatureKey] ??
      (shown
        ? shown.signature
        : onByDefault(
            batch
              ? await bestEffort(
                  "look up a mail tool's signature default",
                  card.batch?.inputSchema?.(batch.operation, ctx.context.signal),
                )
              : tool?.inputSchema,
            signatureKey,
          ));
    if (added) card.draftFacts = { signature: true };
  }
  const items = Array.isArray(attached) ? attached : attached == null ? [] : [attached];
  if (!items.length) return undefined;
  if (filesFrom?.from === "arguments") {
    const contents = items.map(inlineFile);
    if (contents.every((file) => file !== undefined))
      card.draftFacts = { ...card.draftFacts, files: contents.map(draftFile) };
    return undefined;
  }
  // Only Composio's own connector uploads a file from the bot's computer.
  if (call.connectorCall.route?.connectorId !== "composio") return undefined;
  if (!items.every(isComputerPath)) return undefined;
  const read = connectorFileReader(ctx, call);
  const files: OutgoingDraftFile[] = [];
  let size = 0;
  try {
    for (const path of items) {
      const file = draftFile(await read(path));
      size += file.size;
      if (size > DRAFT_FILES_MAX_BYTES)
        throw new Error("The attached files are too large to send together.");
      files.push(file);
    }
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
  restoreOccurrence(ctx, call);
  return "changed";
}

/**
 * The saved turn still holds the model's own call, before the person's edits. Pointing it at this
 * effect's key lets that call find this effect after a crash or when the new card expires, instead
 * of asking again.
 */
function restoreOccurrence(ctx: RunContext, call: ToolCall) {
  const { kind, idempotencyKey } = call.applied!.effect;
  const prefix = `${ctx.runId}:${kind}:`;
  const [digest, suffix] = idempotencyKey.slice(prefix.length).split(":");
  ctx.state.effects.occurrences.push({
    executionId: call.executionId,
    fingerprint: `${prefix}${digest}`,
    occurrence: Number(suffix ?? 0),
  });
}

/**
 * A changed file takes the approval back in the transaction that posts the new card, and closes
 * the old card as expired, so a crash leaves either the approved email or the new card.
 */
export async function takeBackApproval(
  tx: Prisma.TransactionClient,
  { run, runId }: RunContext,
  { id, status }: { id: string; status: string },
) {
  if (status !== "approved") return;
  await tx.externalEffect.update({ where: { id, status }, data: { status: "intended" } });
  const old = await shownCard(tx, runId, id);
  const closed =
    old &&
    changeMessageBlocks(old.message, (block) =>
      block === old.block ? { ...old.block, expired: true as const } : block,
    );
  if (!closed) return;
  const { id: messageId, threadId } = old.message;
  await tx.message.update({ where: { id: messageId }, data: { blocks: closed.stored } });
  await appendEventInTransaction(tx, {
    spaceId: run.spaceId,
    threadId,
    botId: run.botId,
    type: "thread.message.updated",
    runId,
    payload: { messageId, role: "bot", blocks: closed.blocks },
  });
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
): Promise<ApprovalCardOptions["draftFacts"]> {
  const effect = call.applied?.effect;
  const card = effect && (await shownCard(ctx.deps.prisma, ctx.runId, effect.id));
  if (card) return card.block.outgoingDraft;
  // Approved on a card that cannot be found: no file matches an empty list, so nothing is sent.
  return effect?.status === "approved" ? { files: [] } : undefined;
}

/** The newest card for an effect. A background helper's card is in the main chat, not its own. */
async function shownCard(db: Prisma.TransactionClient, runId: string, effectId: string) {
  const messages = await db.message.findMany({
    where: { runId, role: "bot" },
    orderBy: { seq: "desc" },
    select: { id: true, threadId: true, blocks: true },
  });
  for (const message of messages) {
    for (const block of storedMessageBlocks(message)) {
      if (block.kind === "ask" && block.approvalEffectId === effectId) return { message, block };
    }
  }
  return undefined;
}

/** What a mail tool's own schema says; one that could not be had counts as on, so the card says so. */
function onByDefault(schema: unknown, key: string): boolean {
  const properties = isRecord(schema) ? schema.properties : undefined;
  const property = isRecord(properties) ? properties[key] : undefined;
  return !isRecord(property) || property.default === true;
}

const isComputerPath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !/^https?:\/\//i.test(value);

/** A file whose contents are in the arguments; an inline image belongs to the body, not the list. */
function inlineFile(value: unknown): Pick<ComputerFile, "name" | "content"> | undefined {
  if (!isRecord(value) || value.inline === true) return undefined;
  const { filename, content, mimeType: _mimeType, inline: _inline, ...others } = value;
  if (
    Object.keys(others).length ||
    typeof filename !== "string" ||
    !filename ||
    typeof content !== "string" ||
    !/^[\w+/-]+={0,2}$/.test(content) ||
    content.replace(/=+$/, "").length % 4 === 1
  )
    return undefined;
  return { name: filename, content: Buffer.from(content, "base64") };
}

function draftFile({ name, content }: Pick<ComputerFile, "name" | "content">): OutgoingDraftFile {
  return {
    name: markHiddenCharacters(name),
    size: content.byteLength,
    hash: createHash("sha256").update(content).digest("hex"),
  };
}
