import type { MessageBlock } from "@rakazo/contracts";
import { AGENT_IMPORT_ASK_ACTION_ID } from "@rakazo/contracts";
import { askDetailIsMarkdown, isQuestionAskBlock, isSecretAskBlock } from "../asks/ask-kind.js";
import { messagingProviderLabel } from "../messaging/messaging-providers.js";
import { CARD_TITLE_ESCAPED_CHARACTERS } from "../runs/action-approval.js";
import { isSettledApprovalBlock } from "../runs/approval/settled-approval.js";
import { productTextLines } from "./product-text.js";

/** A relayed chat-app message with who sent it and over what. */
export function channelMessageLine(
  block: Extract<MessageBlock, { kind: "channel_message" }>,
): string {
  return `${block.fromLabel} (${messagingProviderLabel(block.provider, block.transport)}): ${block.text}`;
}

export function feedbackReceiptText(
  block: Extract<MessageBlock, { kind: "feedback_receipt" }>,
): string {
  return `${block.description}\nReceipt ${block.reportId}`;
}

/** Cards a tool posts while the reply is still streaming. */
export function isMidTurnCardMessage(blocks: readonly MessageBlock[]): boolean {
  return (
    blocks.length > 0 &&
    blocks.every((block) => block.kind === "feedback_receipt" || block.kind === "products")
  );
}

/** The message text available for selection, including receipt references. */
export function selectableMessageText(message: { blocks: readonly MessageBlock[] }): string {
  return message.blocks
    .map((block) => {
      if (block.kind === "channel_message") return channelMessageLine(block);
      if (block.kind === "feedback_receipt") return feedbackReceiptText(block);
      if (block.kind === "products") return productTextLines(block).join("\n");
      if (block.kind === "point_source") return `${block.app}: ${block.text ?? block.label}`;
      if (block.kind === "text" || block.kind === "progress" || block.kind === "ask")
        return block.text;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * What a chat shows of a message before anything in it is opened, without the apps' own labels
 * and file names. `draw` turns a text's Markdown into what the reader sees.
 */
export function shownMessageText(
  message: { blocks: readonly MessageBlock[] },
  draw: (markdown: string) => string = (text) => text,
): string {
  return message.blocks
    .flatMap((block) => shownBlockTexts(block, draw))
    .filter(Boolean)
    .join("\n");
}

function shownBlockTexts(
  block: MessageBlock,
  draw: (markdown: string) => string,
): Array<string | undefined> {
  switch (block.kind) {
    case "text":
    case "computer":
      return [draw(block.text)];
    case "progress":
      return block.activity ? [] : [draw(block.text)];
    case "ask":
      return shownAskTexts(block, draw);
    case "choice": {
      const picked = block.options.filter((option) => option.id === block.answerId);
      // An answer that is none of the options dismissed the card.
      if (block.answerId && !picked.length) return [];
      const options = block.answerId ? picked : block.options;
      return [block.question, block.subtitle, ...options.map((option) => option.label)];
    }
    case "tool_question": {
      const { source, message, fields } = block.question;
      const asked = block.status === "pending" ? fields : [];
      return [source, message, ...asked.flatMap((field) => [field.label, field.description])];
    }
    case "channel_message":
      return [
        messagingProviderLabel(block.provider, block.transport),
        `${block.fromLabel}: ${block.text}`,
      ];
    case "feedback_receipt":
      return [feedbackReceiptText(block)];
    case "products":
      return productTextLines(block, { links: false });
    case "point_source":
      return [`${block.app}: ${block.label}`];
    case "phone_call":
      return [block.toLabel, block.goal, block.status === "ended" ? block.outcome : block.question];
    case "cloud_agent":
      return [block.title, block.prUrl ? undefined : block.branch];
    case "subagent":
      return [block.name, block.task];
    case "app_connect":
      return [block.name, block.description];
    case "mcp_approval":
      return [block.name, block.endpoint ?? undefined];
    case "import_setup":
      return block.items.map((item) => (item.kind === "model" ? item.title : item.name));
    case "page":
      return [block.title];
    case "app":
      return [block.server];
    case "chart":
    case "child_bot":
    case "routine_event":
      return [block.name];
    default:
      return [];
  }
}

function shownAskTexts(
  block: Extract<MessageBlock, { kind: "ask" }>,
  draw: (markdown: string) => string,
) {
  const title = block.text.replace(new RegExp(`\\\\(${CARD_TITLE_ESCAPED_CHARACTERS})`, "g"), "$1");
  if (isQuestionAskBlock(block)) {
    const detail = block.detail && askDetailIsMarkdown(block) ? draw(block.detail) : block.detail;
    // The phone leaves the agent import to the web and desktop apps.
    const options = block.actions?.filter((action) => action.id !== AGENT_IMPORT_ASK_ACTION_ID);
    return [title, detail, ...(options ?? []).map((action) => action.label)];
  }
  // These cards draw their detail in another form, fold it away, or leave it out.
  const replaced = block.emailEnvelope || block.routineUpdate || block.receipt;
  const hidden = isSecretAskBlock(block) ? !block.oneTimeCode : isSettledApprovalBlock(block);
  return [title, replaced || hidden ? undefined : block.detail];
}

/** Plain message text for clipboard copy. */
export function copyableMessageText(message: { blocks: readonly MessageBlock[] }): string {
  return selectableMessageText(message).trim();
}

/** Several messages for one clipboard copy, in the order given, a blank line between them. */
export function copyableMessagesText(
  messages: readonly { blocks: readonly MessageBlock[] }[],
): string {
  return messages.map(copyableMessageText).filter(Boolean).join("\n\n");
}
