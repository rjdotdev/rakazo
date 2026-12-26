import { createHash } from "node:crypto";
import type { ComputerFile, OutgoingDraftDescriptor } from "@rakazo/adapter-kit";
import type { OutgoingDraftFile } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters } from "@rakazo/core";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import {
  describedActions,
  outgoingDraftTarget,
  previewOutgoingDraft,
} from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import type { readCallFiles } from "../files/approved-files.js";
import type { ToolCall } from "./run-tool-gate.js";

const DRAFT_FILES_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Completes the card of a call that is about to ask with the files it sends. Returns an error in
 * place of a card when one of them cannot be sent. Only an email that needs the full card still
 * gets it then, and the card says which file is missing.
 */
export async function fillCard(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  { files, error }: Awaited<ReturnType<typeof readCallFiles>>,
): Promise<ApprovalCardOptions | { error: string }> {
  const filled: ApprovalCardOptions = { ...card, files };
  const draft = call.connectorCall.fileArguments?.length
    ? undefined
    : draftAttachments(card, call.args, ctx.secrets);
  if (error && (draft ? draft.attached.length : !isEmail(card, call))) return { error };
  if (!draft?.attached.length) return filled;
  if (draft.from === "arguments") {
    const contents = draft.attached.map(inlineFile);
    if (contents.every((file) => file !== undefined))
      filled.draftFacts = { files: contents.map(draftFile) };
  } else if (files.length === draft.attached.length) {
    if (files.reduce((total, { size }) => total + size, 0) > DRAFT_FILES_MAX_BYTES)
      return { error: "The attached files are too large to send together." };
    filled.draftFacts = {
      files: files.map(({ name, size, hash }) => ({
        name: markHiddenCharacters(name),
        size,
        hash,
      })),
    };
  }
  return filled;
}

/** What an email attaches when all else it says fits the draft card. */
function draftAttachments(
  card: ApprovalCardOptions,
  callArgs: Record<string, unknown>,
  secrets: string[],
) {
  const target = card.allowOutgoingDraft ? outgoingDraftTarget(card, callArgs) : undefined;
  if (!target || target.descriptor.kind === "reply") return undefined;
  const { descriptor, args } = target;
  const from = extrasOf(descriptor)?.files;
  const { [from?.key ?? ""]: value, ...others } = args;
  if (!previewOutgoingDraft(descriptor, others, secrets, { signature: true })) return undefined;
  const attached: unknown[] = Array.isArray(value) ? value : value == null ? [] : [value];
  return { attached, from: from?.from };
}

const extrasOf = (descriptor: OutgoingDraftDescriptor) =>
  descriptor.kind === "post" ? undefined : descriptor.extras;

const isEmail = (card: ApprovalCardOptions, { args, connectorCall }: ToolCall) =>
  !connectorCall.fileArguments?.length &&
  describedActions(card, args).some(({ kind }) => kind === "email" || kind === "reply");

/**
 * The saved turn still holds the model's own call, before the person's edits. Pointing it at this
 * effect's key lets that call find this effect after a crash or when the new card expires, instead
 * of asking again.
 */
export function restoreOccurrence(ctx: RunContext, call: ToolCall) {
  const { kind, idempotencyKey } = call.applied!.effect;
  const prefix = `${ctx.runId}:${kind}:`;
  const [digest, suffix] = idempotencyKey.slice(prefix.length).split(":");
  ctx.state.effects.occurrences.push({
    executionId: call.executionId,
    fingerprint: `${prefix}${digest}`,
    occurrence: Number(suffix ?? 0),
  });
}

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
