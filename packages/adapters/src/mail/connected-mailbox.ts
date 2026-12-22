import type {
  ConnectedApi,
  ConnectedApiRequest,
  MailAttachmentContent,
  MailDraft,
  MailListThreadsInput,
  MailSendResult,
  MailThreadDetail,
  MailThreadStateInput,
  MailThreadSummary,
} from "@rakazo/adapter-kit";
import { ATTACHMENT_MAX_BYTES, MAIL_UNREACHABLE } from "@rakazo/contracts";
import { ClientError, ResponseTooLargeError } from "@rakazo/core";
import { inboundEmailBodyText } from "../email/inbound-email-text.js";

/** Conversations one listing reads. */
export const CONNECTED_THREAD_LIMIT = 25;
const SNIPPET_CHARS = 160;

export type ConnectedListInput = Pick<MailListThreadsInput, "folder" | "search"> & {
  limit: number;
};

/** One connected account's mailbox, over its provider's API. */
export interface ConnectedMailbox {
  overview(): Promise<{ address: string; unreadCount: number }>;
  listThreads(input: ConnectedListInput): Promise<MailThreadSummary[]>;
  getThread(threadId: string): Promise<MailThreadDetail | null>;
  setThreadState(input: MailThreadStateInput): Promise<{ threadId: string; updated: number }>;
  send(draft: MailDraft): Promise<MailSendResult>;
  attachment(messageId: string, attachmentId: string): Promise<MailAttachmentContent>;
}

const MAY_HAVE_SENT = "The email may have been sent. Check your Sent folder before trying again.";
const TOO_LARGE = "This is too large to open here. Open it in your email app.";
const UNREACHABLE = "The mail service couldn't be reached. Try again.";

function refusal(status: number): ClientError {
  if (status === 401 || status === 403) {
    return new ClientError(
      "FORBIDDEN",
      "Reconnect this account in Connect apps and allow access to mail.",
    );
  }
  if (status === 404) return new ClientError("NOT_FOUND", "That email is no longer there.");
  if (status === 429) {
    return new ClientError("TOO_MANY_REQUESTS", "The mail service is busy. Try again shortly.");
  }
  return new ClientError("SERVICE_UNAVAILABLE", UNREACHABLE, MAIL_UNREACHABLE);
}

const succeeded = (status: number) => status >= 200 && status < 300;

export async function mailRequest(api: ConnectedApi, request: ConnectedApiRequest) {
  let response: Awaited<ReturnType<ConnectedApi>>;
  try {
    response = await api(request);
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new ClientError("UNPROCESSABLE_CONTENT", TOO_LARGE);
    }
    throw new ClientError("SERVICE_UNAVAILABLE", UNREACHABLE, MAIL_UNREACHABLE, { cause: error });
  }
  if (!succeeded(response.status)) throw refusal(response.status);
  return response.data;
}

/** The one request that sends. It is never repeated, and a lost answer is reported as unknown. */
export async function deliver(api: ConnectedApi, request: ConnectedApiRequest) {
  let response: Awaited<ReturnType<ConnectedApi>>;
  try {
    response = await api(request);
  } catch (error) {
    throw new ClientError("CONFLICT", MAY_HAVE_SENT, undefined, { cause: error });
  }
  const { status } = response;
  if (succeeded(status)) return response.data;
  if (status === 408 || status >= 500) throw new ClientError("CONFLICT", MAY_HAVE_SENT);
  throw refusal(status);
}

export async function bodyText(plain: string | undefined, html: string | undefined) {
  return (await inboundEmailBodyText(plain, html)).wholeText;
}

export function snippetOf(text: string): string {
  return text.slice(0, SNIPPET_CHARS).replace(/\s+/g, " ").trim();
}

export function requireAttachmentSize(size: number) {
  if (size > ATTACHMENT_MAX_BYTES) {
    throw new ClientError(
      "UNPROCESSABLE_CONTENT",
      "This file is over 10 MB. Open it in your email app.",
    );
  }
}

/** Room for a file of the largest size as base64 inside the provider's JSON. */
export const ATTACHMENT_RESPONSE_MAX_BYTES = Math.ceil(ATTACHMENT_MAX_BYTES * 1.4);
