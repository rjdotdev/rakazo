import type { MessageBlock } from "@rakazo/contracts";
import type { ThreadItem, VoiceChatMessage } from "../calls/voice-chat-groups.js";
import { isApprovalAskBlock } from "../runs/action-approval.js";

export type ApprovalStackCardKind = "action_approval" | "mcp_approval";

/** The fields approval stacking reads; web `ThreadMessage` and mobile `MobileMessage` both satisfy it. */
export type ApprovalStackMessage = {
  id: string;
  role: string;
  runId?: string;
  blocks: readonly MessageBlock[];
};

export type ApprovalStackGroup<T extends ApprovalStackMessage = ApprovalStackMessage> = {
  kind: "approvalStack";
  /** Stable key tied to the run, card kind, and first pending card id. */
  key: string;
  runId: string;
  cardKind: ApprovalStackCardKind;
  messages: T[];
};

export type ApprovalStackEntry<T extends ApprovalStackMessage = ApprovalStackMessage> =
  | { kind: "message"; message: T }
  | ApprovalStackGroup<T>;

export type TranscriptEntry<T extends VoiceChatMessage = VoiceChatMessage> =
  | ThreadItem<T>
  | ApprovalStackGroup<T>;

function approvalStackKind(message: ApprovalStackMessage): ApprovalStackCardKind | undefined {
  if (message.role !== "bot" || !message.runId) return undefined;
  const visible = message.blocks.filter(
    (block) => block.kind !== "thinking" && block.kind !== "steps",
  );
  if (visible.length !== 1) return undefined;
  const block = visible[0];
  if (!block) return undefined;
  if (
    block.kind === "ask" &&
    block.status !== "answered" &&
    !block.expired &&
    isApprovalAskBlock(block) &&
    !block.outgoingDraft &&
    !block.instructionUpdate &&
    !block.settingsUpdate &&
    !block.routineUpdate &&
    !block.receipt
  ) {
    return "action_approval";
  }
  if (block.kind === "mcp_approval" && (block.status ?? "pending") === "pending") {
    return "mcp_approval";
  }
  return undefined;
}

/**
 * Groups runs of 2+ consecutive unanswered approval cards that share the same `runId`
 * and card kind into one stack descriptor. Single cards, answered cards, non-approval
 * messages, and cards from different runs remain untouched.
 */
export function groupApprovalStacks<T extends ApprovalStackMessage>(
  messages: readonly T[],
): ApprovalStackEntry<T>[] {
  const entries: ApprovalStackEntry<T>[] = [];
  let pending: T[] = [];
  let pendingRunId: string | undefined;
  let pendingKind: ApprovalStackCardKind | undefined;

  const flush = () => {
    if (pending.length === 0) return;
    if (pending.length >= 2 && pendingRunId && pendingKind) {
      entries.push({
        kind: "approvalStack",
        key: `approval-stack:${pendingRunId}:${pendingKind}:${pending[0]!.id}`,
        runId: pendingRunId,
        cardKind: pendingKind,
        messages: pending,
      });
    } else {
      for (const message of pending) {
        entries.push({ kind: "message", message });
      }
    }
    pending = [];
    pendingRunId = undefined;
    pendingKind = undefined;
  };

  for (const message of messages) {
    const cardKind = approvalStackKind(message);
    if (!cardKind || !message.runId) {
      flush();
      entries.push({ kind: "message", message });
      continue;
    }
    if (pendingRunId === message.runId && pendingKind === cardKind) {
      pending.push(message);
      continue;
    }
    flush();
    pending = [message];
    pendingRunId = message.runId;
    pendingKind = cardKind;
  }

  flush();
  return entries;
}

/** Runs `groupApprovalStacks` across each contiguous run of non-voice-chat transcript items. */
export function groupTranscriptApprovalStacks<T extends VoiceChatMessage>(
  items: readonly ThreadItem<T>[],
): TranscriptEntry<T>[] {
  const entries: TranscriptEntry<T>[] = [];
  let pending: T[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    entries.push(...groupApprovalStacks(pending));
    pending = [];
  };

  for (const item of items) {
    if (item.kind === "voiceChat") {
      flush();
      entries.push(item);
    } else {
      pending.push(item.message);
    }
  }

  flush();
  return entries;
}
