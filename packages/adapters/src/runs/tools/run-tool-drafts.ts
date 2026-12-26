import { createHash } from "node:crypto";
import type { ComputerFile, ConnectorTool, MailboxFacts } from "@rakazo/adapter-kit";
import type { EmailContext, OutgoingDraftFile } from "@rakazo/contracts";
import {
  connectorKindFromToolName,
  connectorToolApprovalIdentity,
  deadlineSignal,
  isRecord,
  markHiddenCharacters,
  resolveActionApprovalForTools,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import {
  describedActions,
  outgoingDraftTarget,
  previewOutgoingDraft,
} from "../../approvals/approval-ask.js";
import { withAllowedConnections } from "../../integrations/connection-context.js";
import { shownEmailContext, statedMailboxFacts } from "../../integrations/email-context.js";
import type { RunContext } from "../assembly/run-context.js";
import type { readCallFiles } from "../files/approved-files.js";
import type { ToolCall } from "./run-tool-gate.js";

const DRAFT_FILES_MAX_BYTES = 50 * 1024 * 1024;

/** For all reads of one card together, so a slow mailbox never holds it back. */
const MAILBOX_READ_MS = 4_000;

/** A card with what its mailbox said, before the part that only its owner reads is taken off. */
export type FilledCard = Omit<ApprovalCardOptions, "emailContext"> & {
  emailContext?: EmailContext;
};

/**
 * Completes the card of a call that is about to ask: the files it sends and, for an email, what
 * its mailbox adds. Returns an error in place of a card when a file cannot be sent. Only an email
 * that needs the full card still gets it then, and the card says which file is missing. A call
 * whose files are not known yet asks too: the check after the approval asks again to show them.
 */
export async function fillCard(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  { files, error, unchecked }: Awaited<ReturnType<typeof readCallFiles>>,
  tool: ConnectorTool | undefined,
): Promise<FilledCard | { error: string }> {
  const draft = call.connectorCall.fileArguments?.length
    ? undefined
    : draftAttachments(card, call.args, ctx.secrets);
  if (error && !unchecked && (draft ? draft.attached.length : !isEmail(card, call)))
    return { error };
  const facts = await mailboxFacts(ctx, call, card, tool);
  const filled: FilledCard = {
    ...card,
    files,
    filesUnchecked: unchecked,
    ...(facts?.signature === undefined
      ? {}
      : { draftFacts: { signature: facts.signature !== null } }),
    ...(facts ? { emailContext: shownEmailContext(facts, ctx.secrets) } : {}),
  };
  if (!draft?.attached.length) return filled;
  if (draft.from === "arguments") {
    const contents = draft.attached.map(inlineFile);
    if (contents.every((file) => file !== undefined))
      filled.draftFacts = { ...filled.draftFacts, files: contents.map(draftFile) };
  } else if (files.length === draft.attached.length) {
    if (files.reduce((total, { size }) => total + size, 0) > DRAFT_FILES_MAX_BYTES)
      return { error: "The attached files are too large to send together." };
    filled.draftFacts = {
      ...filled.draftFacts,
      files: files.map(({ name, size, hash }) => ({
        name: markHiddenCharacters(name),
        size,
        hash,
      })),
    };
  }
  return filled;
}

/** Undefined unless the call sends one email that the owner themselves asked for in a bot's chat. */
async function mailboxFacts(
  ctx: RunContext,
  call: ToolCall,
  card: ApprovalCardOptions,
  tool: ConnectorTool | undefined,
): Promise<MailboxFacts | undefined> {
  const target = card.allowOutgoingDraft ? outgoingDraftTarget(card, call.args) : undefined;
  if (!target || (target.descriptor.kind !== "email" && target.descriptor.kind !== "reply"))
    return undefined;
  const stated = statedMailboxFacts(
    target.descriptor,
    target.args,
    target.batch ? undefined : tool?.inputSchema,
  );
  const { connector, prisma } = ctx.deps;
  if (!connector?.emailContext) return stated;
  const { signal } = ctx.context;
  const read = await bestEffort(
    "read what a mailbox adds to an email",
    (async () => {
      const allows = await readsAllowed(ctx, call, card);
      const context = await withAllowedConnections(prisma, ctx.context);
      return connector.emailContext!(
        { ...call.connectorCall, args: call.args },
        { ...context, signal: deadlineSignal(MAILBOX_READ_MS, signal) },
        allows,
      );
    })(),
    signal,
  );
  signal.throwIfAborted();
  const answered = (stated.answered ?? read?.answered) && {
    ...stated.answered,
    ...read?.answered,
  };
  return { ...stated, ...read, answered };
}

/** A read the person set to ask or block is not made for a card. */
async function readsAllowed(ctx: RunContext, call: ToolCall, { batch }: ApprovalCardOptions) {
  const rules = await ctx.trust.loadApprovalRules();
  const providers = ctx.tools.connectedPlugins.map(({ provider }) => provider);
  const { tool, route } = call.connectorCall;
  return (read: string) => {
    if (!route || !tool.includes(route.toolName)) return false;
    const { name, aliases } = connectorToolApprovalIdentity(tool.replace(route.toolName, read), {
      ...route,
      toolName: read,
    });
    const connectorKind = connectorKindFromToolName(name, providers);
    return (
      resolveActionApprovalForTools({
        tools: [{ name, aliases, connectorKind, readOnly: true, vettedRead: true }],
        wrapper: batch
          ? { name: tool, connectorKind: connectorKindFromToolName(tool, providers) }
          : undefined,
        rules,
      }).decision === "allow"
    );
  };
}

/** What an email attaches when all else it says fits the draft card. */
function draftAttachments(
  card: ApprovalCardOptions,
  callArgs: Record<string, unknown>,
  secrets: string[],
) {
  const target = card.allowOutgoingDraft ? outgoingDraftTarget(card, callArgs) : undefined;
  if (!target || target.descriptor.kind === "post" || target.descriptor.kind === "reply")
    return undefined;
  const { descriptor, args } = target;
  const from = target.descriptor.extras?.files;
  const { [from?.key ?? ""]: value, ...others } = args;
  if (!previewOutgoingDraft(descriptor, others, secrets, { signature: true })) return undefined;
  const attached: unknown[] = Array.isArray(value) ? value : value == null ? [] : [value];
  return { attached, from: from?.from };
}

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
