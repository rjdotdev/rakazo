import { createHash } from "node:crypto";
import type { ComputerFile, ConnectorTool } from "@rakazo/adapter-kit";
import type { OutgoingDraftFile } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters } from "@rakazo/core";
import { PENDING_ASK_SCAN, reopenOutgoingDraft, storedMessageBlocks } from "@rakazo/db";
import type { ApprovalCardOptions, DraftFacts } from "../../approvals/approval-ask.js";
import { outgoingDraftTarget, previewOutgoingDraft } from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { connectorFileReader } from "./run-tools-files.js";

const DRAFT_FILES_MAX_BYTES = 50 * 1024 * 1024;
const FILE_CHANGED =
  "An attached file changed, so this email was not sent. Check the new file and send again.";

/**
 * Gets a draft's card ready to show, or checks an approved draft before it is sent. Returns the
 * call's result when a file changed or could not be read; otherwise the gate goes on.
 */
export async function prepareDraft(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  tool: ConnectorTool | undefined,
  needsApproval: boolean,
  requestApproval: (ctx: RunContext, call: ToolCall, card: ApprovalCardOptions) => Promise<unknown>,
): Promise<{ result: unknown; replayed?: true } | undefined> {
  const { applied } = call;
  if (needsApproval && applied?.effect.status === "intended") {
    const read = await readDraftFacts(ctx, call, card, tool?.inputSchema);
    if ("error" in read) return { result: await call.finish(read) };
    card.draftFacts = read.facts;
  } else if (applied?.duplicate && applied.effect.status === "approved") {
    const error = await checkApprovedDraft(ctx, call, card);
    if (card.onPaused) return { result: await requestApproval(ctx, call, card) };
    if (error === undefined) return undefined;
    const early = await call.claimOrReturn("approved");
    return early === undefined
      ? { result: await call.finish({ error }) }
      : { result: early, replayed: true };
  }
  return undefined;
}

/**
 * Reads what a draft card must show beyond the call's arguments: each attached file as it is now,
 * and a signature the mail tool adds. An email the card cannot show in full gets no facts, which
 * leaves it on the full approval card.
 */
export async function readDraftFacts(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  inputSchema: unknown,
): Promise<{ facts?: DraftFacts } | { error: string }> {
  const target = card.allowOutgoingDraft && outgoingDraftTarget(card, call.args);
  if (!target || target.descriptor.kind === "post" || !target.descriptor.extras) return {};
  const { descriptor, args } = target;
  const { files, signature: signatureKey } = target.descriptor.extras;
  let signature: DraftFacts = {};
  if (signatureKey) {
    // The bot asked for it, or the tool's own schema says it is added unless turned off.
    const schema =
      args[signatureKey] !== undefined
        ? undefined
        : target.batch
          ? await card.batch?.inputSchema?.(target.batch.operation, ctx.context.signal)
          : inputSchema;
    if (args[signatureKey] === true || onByDefault(schema, signatureKey))
      signature = { signature: true };
  }
  const attached = files ? args[files.key] : undefined;
  const items = Array.isArray(attached) ? attached : attached == null ? [] : [attached];
  if (!files || !items.length) return { facts: signature };
  const { [files.key]: _files, ...rest } = args;
  if (!previewOutgoingDraft(descriptor, rest, ctx.secrets, signature)) return {};
  if (files.from === "arguments") {
    const contents = items.map(inlineFile);
    return contents.every((file) => file !== undefined)
      ? { facts: { ...signature, files: contents.map(draftFile) } }
      : {};
  }
  if (!items.every(isComputerPath)) return {};
  const read = await readFiles(ctx, call, items);
  if ("error" in read) return read;
  return { facts: { ...signature, files: read.files.map(draftFile) } };
}

/**
 * Checks an approved draft's files against the ones its card showed. Unchanged files are kept on
 * the call, so the bytes that were checked are the bytes that are uploaded. For a changed file,
 * `card` becomes a new card whose pause puts the draft back to waiting.
 */
async function checkApprovedDraft(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
): Promise<string | undefined> {
  const target = card.allowOutgoingDraft && outgoingDraftTarget(card, call.args);
  if (!target || target.descriptor.kind === "post") return undefined;
  const files = target.descriptor.extras?.files;
  if (files?.from !== "computer") return undefined;
  const effect = call.applied!.effect;
  const approved = await approvedDraft(ctx, effect.id);
  if (!approved?.draft?.files) return undefined;
  const attached = target.args[files.key];
  const paths = (Array.isArray(attached) ? attached : [attached]).filter(isComputerPath);
  const read = await readFiles(ctx, call, paths);
  if ("error" in read) return read.error;
  const now = read.files.map(draftFile);
  if (now.map(({ hash }) => hash).join() === approved.draft.files.map(({ hash }) => hash).join()) {
    call.checkedFiles = new Map(paths.map((path, index) => [path, read.files[index]!]));
    return undefined;
  }
  restoreOccurrence(ctx, call.executionId, effect);
  const { run, bot, thread, runId } = ctx;
  Object.assign(card, {
    reviewReason: FILE_CHANGED,
    draftFacts: { files: now, ...(approved.draft.signature ? { signature: true } : {}) },
    onPaused: (tx) =>
      reopenOutgoingDraft(tx, {
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        runId,
        effectId: effect.id,
        messageId: approved.messageId,
      }),
  } satisfies ApprovalCardOptions);
  return undefined;
}

/** A schema that states no default leaves it unknown, and the card then says nothing. */
function onByDefault(schema: unknown, key: string): boolean {
  const properties = isRecord(schema) ? schema.properties : undefined;
  const property = isRecord(properties) ? properties[key] : undefined;
  return isRecord(property) && property.default === true;
}

async function approvedDraft(ctx: RunContext, effectId: string) {
  const messages = await ctx.deps.prisma.message.findMany({
    where: { threadId: ctx.thread.id, runId: ctx.runId, role: "bot" },
    orderBy: { seq: "desc" },
    take: PENDING_ASK_SCAN,
    select: { id: true, blocks: true },
  });
  for (const message of messages) {
    for (const block of storedMessageBlocks(message)) {
      if (block.kind === "ask" && block.approvalEffectId === effectId)
        return { messageId: message.id, draft: block.outgoingDraft };
    }
  }
  return undefined;
}

/**
 * The saved turn still holds the model's own call, before the person's edits. Pointing it at this
 * effect's key lets that call find this effect when the new card expires, instead of asking again.
 */
function restoreOccurrence(
  ctx: RunContext,
  executionId: string,
  effect: { kind: string; idempotencyKey: string },
) {
  const prefix = `${ctx.runId}:${effect.kind}:`;
  const [digest, suffix] = effect.idempotencyKey.slice(prefix.length).split(":");
  ctx.state.effects.occurrences.push({
    executionId,
    fingerprint: `${prefix}${digest}`,
    occurrence: Number(suffix ?? 0),
  });
}

async function readFiles(
  ctx: RunContext,
  call: ToolCall,
  paths: readonly string[],
): Promise<{ files: ComputerFile[] } | { error: string }> {
  // A computer that fails to start keeps its own retry, so only a failed read is an answer.
  if (ctx.computer.available !== false) await ctx.computer.get("tool", call.name);
  const read = connectorFileReader(ctx, call);
  const files: ComputerFile[] = [];
  let size = 0;
  try {
    for (const path of paths) {
      const file = await read(path);
      size += file.content.byteLength;
      if (size > DRAFT_FILES_MAX_BYTES)
        return { error: "The attached files are too large to send together." };
      files.push(file);
    }
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    return {
      error: error instanceof Error ? error.message : "An attached file could not be read.",
    };
  }
  return { files };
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
    !/^[\w+/-]+={0,2}$/.test(content)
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
