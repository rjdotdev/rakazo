import type { ThreadItem, VoiceChatMessage } from "../calls/voice-chat-groups.js";

/** The fields approval stacking reads; web `ThreadMessage` and mobile `MobileMessage` both satisfy it. */
export type ApprovalStackMessage = Pick<VoiceChatMessage, "id" | "role" | "runId" | "blocks">;

export type ApprovalStackGroup<T extends ApprovalStackMessage = ApprovalStackMessage> = {
  kind: "approvalStack";
  /** List key tied to the run and first pending card id. */
  key: string;
  runId: string;
  messages: T[];
};

export type TranscriptEntry<T extends VoiceChatMessage = VoiceChatMessage> =
  | ThreadItem<T>
  | ApprovalStackGroup<T>;

function isPendingMcpApproval(message: ApprovalStackMessage): boolean {
  if (message.role !== "bot" || !message.runId) return false;
  const visible = message.blocks.filter(
    (block) => block.kind !== "thinking" && block.kind !== "steps",
  );
  if (visible.length !== 1) return false;
  const block = visible[0];
  return block?.kind === "mcp_approval" && (block.status ?? "pending") === "pending";
}

/**
 * Groups 2+ consecutive pending `mcp_approval` cards sharing the same `runId` into one stack in
 * a single pass over transcript items. Action approvals are excluded because the backend shares one
 * pause per run (`run-tool-gate.ts`), and runless import cards stay standalone. Flushes on voice
 * chats, non-candidates, different runs, and any id in `breakBeforeIds` so time and unread
 * boundaries stay attached to the message that owns them.
 */
export function groupTranscriptApprovalStacks<T extends VoiceChatMessage>(
  items: readonly ThreadItem<T>[],
  breakBeforeIds?: ReadonlySet<string>,
): TranscriptEntry<T>[] {
  const entries: TranscriptEntry<T>[] = [];
  let pending: T[] = [];
  let pendingRunId: string | undefined;

  const flush = () => {
    if (pending.length >= 2 && pendingRunId) {
      entries.push({
        kind: "approvalStack",
        key: `approval-stack:${pendingRunId}:${pending[0]!.id}`,
        runId: pendingRunId,
        messages: pending,
      });
    } else {
      for (const message of pending) {
        entries.push({ kind: "message", message });
      }
    }
    pending = [];
    pendingRunId = undefined;
  };

  for (const item of items) {
    if (item.kind === "voiceChat") {
      flush();
      entries.push(item);
      continue;
    }
    const { message } = item;
    if (!isPendingMcpApproval(message) || !message.runId) {
      flush();
      entries.push(item);
      continue;
    }
    if (pendingRunId === message.runId && !breakBeforeIds?.has(message.id)) {
      pending.push(message);
      continue;
    }
    flush();
    pending = [message];
    pendingRunId = message.runId;
  }

  flush();
  return entries;
}

export type ApprovalStackView = {
  expanded: boolean;
  activeIndex: number;
  activeMessageId: string;
};

/** Resolves expanded and active card state by member id so surviving cards keep selection across shifts. */
export function resolveApprovalStackView<T extends ApprovalStackMessage>(
  messages: readonly T[],
  expandedIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
): ApprovalStackView {
  const expanded = messages.some((message) => expandedIds.has(message.id));
  const selectedIndex = messages.findIndex((message) => selectedIds.has(message.id));
  const activeIndex = selectedIndex === -1 ? 0 : selectedIndex;
  return {
    expanded,
    activeIndex,
    activeMessageId: messages[activeIndex]!.id,
  };
}
