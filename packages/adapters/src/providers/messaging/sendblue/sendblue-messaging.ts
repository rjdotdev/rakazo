import type { MessagingOutboundStatus } from "@rakazo/adapter-kit";
import { asRecord } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import type { AdapterPostableMessage } from "chat";
import { parseMarkdown, stringifyMarkdown, walkAst } from "chat";
import type { SendblueAdapterConfig, SendblueThreadId } from "chat-adapter-sendblue";
import { isPermanentHttpSendError } from "../../../messaging/http-send-error.js";
import {
  IMESSAGE_BASE_CAPABILITIES,
  imessageTransport,
} from "../../../messaging/imessage-platform.js";
import { lazyChatAdapter } from "../../../messaging/lazy-chat-adapter.js";
import {
  defineMessagingPlatform,
  MESSAGING_SEND_TIMEOUT_MS,
  stringField,
} from "../../../messaging/messaging-platform-descriptor.js";

export const sendblueMessaging = defineMessagingPlatform({
  env: {
    sendblueApiKeyId: { name: "SENDBLUE_API_KEY_ID", required: true },
    sendblueApiSecret: { name: "SENDBLUE_API_SECRET", required: true },
    sendblueSigningSecret: { name: "SENDBLUE_SIGNING_SECRET", required: true },
    sendbluePhoneNumber: { name: "SENDBLUE_PHONE_NUMBER", required: true },
  },
  mount(env, options) {
    const lineNumber = env.sendbluePhoneNumber;
    const config: Partial<SendblueAdapterConfig> = {
      apiKey: env.sendblueApiKeyId,
      apiSecret: env.sendblueApiSecret,
      defaultFromNumber: lineNumber,
      webhookSecret: env.sendblueSigningSecret,
      allowedServices: ["iMessage", "SMS", "RCS"],
      // Delivery-status callbacks need a public HTTPS origin; local setups skip them.
      ...(options.inboundOrigin?.startsWith("https://")
        ? {
            statusCallbackUrl: new URL("/api/v1/messaging/webhook/sendblue", options.inboundOrigin)
              .href,
          }
        : {}),
    };
    // chat@4.39 derives thread.isDM solely from the optional Adapter.isDM
    // hook, and chat-adapter-sendblue@0.2.0 omits it — without this every
    // 1:1 message would route as a group. Derive it from the thread id.
    const isDM = (threadId: string) => !decodeSendblueThreadId(threadId).groupId;
    const adapter = lazyChatAdapter(
      "sendblue",
      async () => {
        const { createSendblueAdapter } = await import("chat-adapter-sendblue");
        const sendblue = createSendblueAdapter(config);
        // The SDK's own retries (twice, no idempotency key) would duplicate
        // texts and stall the outbox drain; the outbox owns retries instead.
        Object.assign(sendblue, {
          isDM,
          renderOutbound,
          sdk: sendblue.getSdk().withOptions({
            maxRetries: 0,
            timeout: MESSAGING_SEND_TIMEOUT_MS,
            ...options.sendblueTransport,
          }),
        });
        return sendblue;
      },
      { encodeThreadId: encodeSendblueThreadId, decodeThreadId: decodeSendblueThreadId, isDM },
    );
    return {
      provider: "sendblue",
      capabilities: IMESSAGE_BASE_CAPABILITIES,
      adapter,
      address: lineNumber,
      directThreadId: (address) =>
        encodeSendblueThreadId({ fromNumber: lineNumber, contactNumber: address }),
      peekStatuses: parseSendblueStatuses,
      isPermanentSendError: isPermanentHttpSendError,
      participants: (raw) => sendblueParticipants(raw, lineNumber),
      rosterAt: (raw) => sendblueRosterAt(raw),
      channelName: (raw) => sendblueGroupName(raw),
      transport: (raw) => sendblueTransport(raw),
    };
  },
});

/** The text sent for a reply, in place of the SDK's rendering. */
function renderOutbound(message: AdapterPostableMessage): string {
  if (typeof message === "string") return withoutMarkdownMarks(message);
  if ("markdown" in message) return withoutMarkdownMarks(message.markdown);
  return "ast" in message ? withoutMarkdownMarks(stringifyMarkdown(message.ast)) : "";
}

/**
 * Removes only what Markdown reads as formatting, by position, so all other text is sent as
 * written. The SDK's regular expressions also delete the signs in "5 * 3 * 2".
 */
function withoutMarkdownMarks(source: string): string {
  const edits: [from: number, to: number, by: string][] = [];
  try {
    walkAst(parseMarkdown(source), (node) => {
      const start = node.position?.start.offset ?? 0;
      const end = node.position?.end.offset ?? 0;
      const first = source[start] ?? "";
      if (node.type === "inlineCode") edits.push([start, end, node.value]);
      if (node.type === "image") edits.push([start, end, `${node.alt ?? ""} (${node.url})`.trim()]);
      // Indented code has no marks. A fence's later lines drop the indentation the fence had.
      if (node.type === "code" && node.value && "`~".includes(first)) {
        const line = source.slice(source.lastIndexOf("\n", start) + 1, start);
        const indent = line.replace(/[^>]/g, " ");
        edits.push([start, end, node.value.replaceAll("\n", `\n${indent}`)]);
      }
      // A sign alone on its line is an empty item, and stays.
      if (node.type === "listItem" && node.children.length && "-*+".includes(first))
        edits.push([start, start + 1, "•"]);
      if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        (node.type === "delete" && source.startsWith("~~", start)) ||
        (node.type === "heading" && first === "#") ||
        (node.type === "link" && first === "[")
      ) {
        const from = node.children[0]?.position?.start.offset;
        const to = node.children.at(-1)?.position?.end.offset;
        const address = node.type === "link" ? ` (${node.url})` : "";
        if (from !== undefined && to !== undefined)
          edits.push([start, from, ""], [to, end, address]);
      }
      return node;
    });
  } catch (error) {
    // The parser recurses once per nesting level, so hundreds of nested markers overflow the stack.
    getLogger().warn("sending a Sendblue reply as written: parsing its Markdown failed", { error });
    return source;
  }
  // From the end, so earlier positions still hold.
  return edits
    .sort(([a], [b]) => b - a)
    .reduce((text, [from, to, by]) => text.slice(0, from) + by + text.slice(to), source);
}

/** chat-adapter-sendblue's thread ids, available before its module loads. */
function encodeSendblueThreadId({ fromNumber, contactNumber, groupId }: SendblueThreadId): string {
  const from = Buffer.from(fromNumber).toString("base64url");
  if (groupId) return `sendblue:${from}:g:${Buffer.from(groupId).toString("base64url")}`;
  return `sendblue:${from}:${Buffer.from(contactNumber ?? "").toString("base64url")}`;
}

function decodeSendblueThreadId(threadId: string): SendblueThreadId {
  const [prefix, from, rest, group] = threadId.split(":");
  if (prefix !== "sendblue" || from === undefined || rest === undefined) {
    throw new Error(`Invalid Sendblue thread ID: ${threadId}`);
  }
  const fromNumber = Buffer.from(from, "base64url").toString();
  return rest === "g" && group
    ? { fromNumber, groupId: Buffer.from(group, "base64url").toString() }
    : { fromNumber, contactNumber: Buffer.from(rest, "base64url").toString() };
}

/** Sendblue reports outbound delivery as webhooks the Chat SDK ignores. */
export function parseSendblueStatuses(payload: unknown): MessagingOutboundStatus[] {
  const body = asRecord(payload);
  const handle = body && stringField(body, "message_handle");
  if (body?.is_outbound !== true || !handle) return [];
  return [
    { type: "status", provider: "sendblue", handle, status: stringField(body, "status") ?? "" },
  ];
}

function sendblueParticipants(raw: unknown, lineNumber: string): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  const participants = (raw as { participants?: unknown }).participants;
  if (!Array.isArray(participants)) return [];
  return participants.filter(
    (entry): entry is string => typeof entry === "string" && entry !== lineNumber,
  );
}

/** When Sendblue says the roster was current: the message's send time. */
function sendblueRosterAt(raw: unknown): Date | null {
  if (typeof raw !== "object" || raw === null) return null;
  const sent = (raw as { date_sent?: unknown }).date_sent;
  if (typeof sent !== "string") return null;
  const at = new Date(sent);
  return Number.isNaN(at.getTime()) ? null : at;
}

function sendblueGroupName(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const name = (raw as { group_display_name?: unknown }).group_display_name;
  return typeof name === "string" && name ? name : null;
}

function sendblueTransport(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  return imessageTransport((raw as { service?: unknown }).service);
}
