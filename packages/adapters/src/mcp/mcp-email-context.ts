import type { MailboxFacts } from "@rakazo/adapter-kit";
import { isRecord } from "@rakazo/core";
import { mailText } from "../integrations/email-context.js";

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** The read of Google's own Gmail server that returns the email a call answers. */
export function answeredGmailRead(toolName: string, args: Record<string, unknown>) {
  const messageFormat = "PLAIN_TEXT";
  const threadId = toolName === "send_message" ? text(args.replyThreadId) : undefined;
  if (threadId) return { tool: "get_thread", args: { threadId, messageFormat } };
  const messageId = text(toolName === "reply" ? args.messageId : args.replyToMessageId);
  return messageId ? { tool: "get_message", args: { messageId, messageFormat } } : undefined;
}

/** The newest email in the read's result; a result that does not fit counts as unread. */
export async function answeredGmail(result: unknown): Promise<MailboxFacts["answered"]> {
  const read = resultRecord(result);
  const messages = read?.messages;
  const message = Array.isArray(messages) ? messages.at(-1) : read;
  if (!isRecord(message) || !text(message.subject)) return undefined;
  const body = text(message.plaintextBody);
  return {
    subject: text(message.subject),
    from: text(message.sender),
    date: text(message.date),
    text: body && (await mailText(body, false)),
    link: text(message.viewUrl),
  };
}

function resultRecord(result: unknown): Record<string, unknown> | undefined {
  if (!isRecord(result) || result.isError === true) return undefined;
  if (isRecord(result.structuredContent)) return result.structuredContent;
  const [block] = Array.isArray(result.content) ? result.content : [];
  if (!isRecord(block) || typeof block.text !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(block.text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
