import { createHash } from "node:crypto";
import type { ComputerFile, ConnectorTool } from "@rakazo/adapter-kit";
import type { OutgoingDraftFile } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  changeMessageBlocks,
  loadShownFiles,
  saveShownFiles,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import {
  describedActions,
  outgoingDraftTarget,
  previewOutgoingDraft,
} from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { connectorFileReader } from "./run-tools-files.js";
import { DRAFT_FILE_CHANGED } from "./run-tools-files.prompt.js";

const DRAFT_FILES_MAX_BYTES = 50 * 1024 * 1024;
const FILE_CHANGED =
  "An attached file changed, so this email was not sent. Check the new file and send again.";

/**
 * Reads the files an email attaches: before its card is made, to keep what they are, and after it
 * is approved, to ask again when one is no longer what it was. A draft card also shows them, and
 * a signature the mail tool adds. Returns the call's error when a draft's file could not be read.
 * A failure here would leave an approved email open for a later card to send, so then only
 * stopping the run may throw.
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
  const draft = await draftToShow(ctx, call, card, tool, approved);
  // Only Composio's own connector uploads a file from the bot's computer.
  if (call.connectorCall.route?.connectorId !== "composio") return undefined;
  const attached = describedActions(card, call.args).flatMap(({ descriptor, args }) => {
    const from = descriptor.kind === "post" ? undefined : descriptor.extras?.files;
    return from?.from === "computer" ? listed(args[from.key]) : [];
  });
  const paths = attached.filter(isComputerPath);
  if (!paths.length) return undefined;
  const read = connectorFileReader(ctx, call);
  const files: OutgoingDraftFile[] = [];
  const hashes: string[] = [];
  let size = 0;
  for (const path of paths) {
    try {
      const file = draftFile(await read(path));
      size += file.size;
      if (draft && size > DRAFT_FILES_MAX_BYTES)
        throw new Error("The attached files are too large to send together.");
      files.push(file);
      hashes.push(file.hash);
    } catch (error) {
      // A computer that fails to start stops the run, which then tries again.
      ctx.context.signal.throwIfAborted();
      // The upload reads it again and stops the send.
      if (approved) return undefined;
      if (draft) return { error: error instanceof Error ? error.message : String(error) };
      hashes.push("");
    }
  }
  card.fileHashes = hashes;
  if (draft && paths.length === attached.length) card.draftFacts = { ...card.draftFacts, files };
  if (!approved) return undefined;
  const shown = await loadShownFiles(ctx.deps.prisma, ctx.run, effect.id);
  if (hashes.join() === shown?.join()) return undefined;
  card.reviewReason = FILE_CHANGED;
  restoreOccurrence(ctx, call);
  return "changed";
}

/**
 * Whether the call gets a draft card once its files are read. Adds what its arguments do not say:
 * the signature, and files whose contents they hold.
 */
async function draftToShow(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  tool: ConnectorTool | undefined,
  approved: boolean,
): Promise<boolean> {
  const target = card.allowOutgoingDraft ? outgoingDraftTarget(card, call.args) : undefined;
  if (!target || target.descriptor.kind === "post" || target.descriptor.kind === "reply")
    return false;
  const { args, batch, descriptor } = target;
  const { files: filesFrom, signature: signatureKey } = target.descriptor.extras ?? {};
  const { [filesFrom?.key ?? ""]: attached, ...others } = args;
  if (!previewOutgoingDraft(descriptor, others, ctx.secrets, { signature: true })) return false;
  if (signatureKey) {
    // The answer to a card that showed the signature left it in the arguments.
    const added =
      args[signatureKey] ??
      (!approved &&
        onByDefault(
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
  if (filesFrom?.from === "arguments") {
    const contents = listed(attached).map(inlineFile);
    if (contents.length && contents.every((file) => file !== undefined))
      card.draftFacts = { ...card.draftFacts, files: contents.map(draftFile) };
  }
  return listed(attached).every(isComputerPath);
}

const listed = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value == null ? [] : [value];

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
 * Runs in the transaction that posts a card. Keeps the files it was made for. When a changed file
 * asks again, it also takes the approval back and closes the old card as expired, so a crash
 * leaves either the approved email or the new card.
 */
export async function recordShownFiles(
  tx: Prisma.TransactionClient,
  { run, runId }: RunContext,
  { id, status }: { id: string; status: string },
  { fileHashes }: ApprovalCardOptions,
) {
  if (!fileHashes) return;
  await saveShownFiles(tx, run, id, fileHashes);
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
 * Reads the files a connector uploads. When the person approved an email that attached them, each
 * has to be the file its card was made for, in the same order; any other stops the call before it
 * sends.
 */
export function approvedFileReader(ctx: RunContext, call: ToolCall) {
  const read = connectorFileReader(ctx, call);
  const effect = call.applied?.effect;
  let shown: ReturnType<typeof loadShownFiles> | undefined;
  let next = 0;
  return async (path: string): Promise<ComputerFile> => {
    if (effect?.status !== "approved") return read(path);
    shown ??= loadShownFiles(ctx.deps.prisma, ctx.run, effect.id);
    const hashes = await shown;
    if (!hashes) return read(path);
    const expected = hashes[next++];
    const file = await bestEffort("read an approved email file", read(path));
    if (file && draftFile(file).hash === expected) return file;
    throw new Error(DRAFT_FILE_CHANGED);
  };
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
