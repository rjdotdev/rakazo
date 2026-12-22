import { MIMEType } from "node:util";
import type {
  ConnectedApi,
  MailDraft,
  MailMessage,
  MailThreadStateInput,
  MailThreadSummary,
} from "@rakazo/adapter-kit";
import { ClientError, mapConcurrent } from "@rakazo/core";
import { z } from "zod";
import type { ConnectedListInput, ConnectedMailbox } from "../connected/connected-mailbox.js";
import {
  ATTACHMENT_RESPONSE_MAX_BYTES,
  bodyText,
  deliver,
  mailRequest,
  requireAttachmentSize,
  snippetOf,
} from "../connected/connected-mailbox.js";

const BASE = "/gmail/v1/users/me";
const PARALLEL_READS = 5;

type Part = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: Part[];
};

const PartSchema: z.ZodType<Part> = z.lazy(() =>
  z.object({
    partId: z.string().optional(),
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z
      .object({
        size: z.number().optional(),
        data: z.string().optional(),
        attachmentId: z.string().optional(),
      })
      .optional(),
    parts: z.array(PartSchema).optional(),
  }),
);

const MessageSchema = z.object({
  id: z.string(),
  threadId: z.string().optional(),
  labelIds: z.array(z.string()).default([]),
  snippet: z.string().default(""),
  internalDate: z.string().default("0"),
  payload: PartSchema.optional(),
});
type GmailMessage = z.infer<typeof MessageSchema>;

const ThreadSchema = z.object({ messages: z.array(MessageSchema).default([]) });
const ThreadListSchema = z.object({
  threads: z.array(z.object({ id: z.string() })).default([]),
});

const FOLDERS: Record<ConnectedListInput["folder"], string> = {
  inbox: "in:inbox",
  unread: "in:inbox is:unread",
  sent: "in:sent",
  archived: "-in:inbox -in:sent -in:drafts -in:chats",
};

/** An id as one path segment; the request guard refuses dot segments. */
const segment = encodeURIComponent;

function header(part: Part | undefined, name: string): string {
  const wanted = name.toLowerCase();
  return part?.headers?.find((entry) => entry.name.toLowerCase() === wanted)?.value ?? "";
}

async function mimeHeaders(part: Part | undefined) {
  const { addressParser, decodeWords } = await import("postal-mime");
  const addresses = (name: string) =>
    addressParser(header(part, name), { flatten: true }).flatMap((entry) =>
      "address" in entry && entry.address ? [entry] : [],
    );
  return {
    from: addresses("From")[0],
    to: addresses("To").map((entry) => entry.address!),
    cc: addresses("Cc").map((entry) => entry.address!),
    subject: decodeWords(header(part, "Subject")),
  };
}

function leaves(part: Part | undefined): Part[] {
  if (!part) return [];
  return part.parts?.length ? part.parts.flatMap(leaves) : [part];
}

function charsetOf(contentType: string): string {
  try {
    return new MIMEType(contentType).params.get("charset")?.toLowerCase() ?? "utf-8";
  } catch {
    return "utf-8";
  }
}

function decodeText(bytes: Buffer, contentType: string): string {
  const charset = charsetOf(contentType);
  // Valid UTF-8 is read as such; anything else in the charset its part declares.
  if (!charset.startsWith("iso-2022")) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {}
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

const isSent = (message: GmailMessage) => message.labelIds.includes("SENT");
const isUnread = (message: GmailMessage) => message.labelIds.includes("UNREAD") && !isSent(message);
const at = (message: GmailMessage) => new Date(Number(message.internalDate)).toISOString();
const visible = (messages: GmailMessage[]) =>
  messages.filter((message) => !message.labelIds.includes("DRAFT"));

/** Archived when something was received and none of the conversation is left in the inbox. */
function isArchived(messages: GmailMessage[]) {
  return (
    messages.some((message) => !isSent(message)) &&
    !messages.some((message) => message.labelIds.includes("INBOX"))
  );
}

export function gmailMailbox(api: ConnectedApi, mailboxId: string): ConnectedMailbox {
  const get = (path: string, query?: Record<string, string>, maxBytes?: number) =>
    mailRequest(api, { method: "GET", path: `${BASE}${path}`, query, maxBytes });

  const address = async () =>
    z.object({ emailAddress: z.string() }).parse(await get("/profile")).emailAddress;

  const readThread = async (threadId: string, query: Record<string, string>) =>
    ThreadSchema.parse(await get(`/threads/${segment(threadId)}`, query));

  const readMessage = async (messageId: string, query: Record<string, string>) =>
    MessageSchema.parse(await get(`/messages/${segment(messageId)}`, query));

  const attachmentData = async (messageId: string, attachmentId: string, maxBytes?: number) =>
    z
      .object({ data: z.string() })
      .parse(
        await get(
          `/messages/${segment(messageId)}/attachments/${segment(attachmentId)}`,
          undefined,
          maxBytes,
        ),
      ).data;

  const partText = async (messageId: string, part: Part | undefined) => {
    if (!part?.body) return undefined;
    // Gmail hands large bodies over separately, like a file.
    const data =
      part.body.data ??
      (part.body.attachmentId
        ? await attachmentData(messageId, part.body.attachmentId)
        : undefined);
    return data === undefined
      ? undefined
      : decodeText(Buffer.from(data, "base64url"), header(part, "Content-Type"));
  };

  const toMessage = async (threadId: string, message: GmailMessage, archived: boolean) => {
    const headers = await mimeHeaders(message.payload);
    const parts = leaves(message.payload);
    const bodyPart = (mimeType: string) =>
      parts.find((part) => part.mimeType === mimeType && !part.filename);
    const receivedAt = at(message);
    return {
      id: message.id,
      threadId,
      mailboxId,
      messageId: header(message.payload, "Message-ID") || null,
      references: header(message.payload, "References").split(/\s+/).filter(Boolean),
      fromAddress: headers.from?.address ?? "",
      fromName: headers.from?.name ?? "",
      to: headers.to,
      cc: headers.cc,
      subject: headers.subject,
      text: await bodyText(
        await partText(message.id, bodyPart("text/plain")),
        await partText(message.id, bodyPart("text/html")),
      ),
      sent: isSent(message),
      readAt: isUnread(message) ? null : receivedAt,
      archivedAt: archived ? receivedAt : null,
      receivedAt,
      attachments: parts.flatMap((part) =>
        part.filename && part.partId
          ? [
              {
                id: part.partId,
                name: part.filename,
                mimeType: part.mimeType,
                size: part.body?.size,
              },
            ]
          : [],
      ),
      labelIds: [],
    } satisfies MailMessage;
  };

  const summary = async (threadId: string): Promise<MailThreadSummary | undefined> => {
    let messages: GmailMessage[];
    try {
      messages = visible((await readThread(threadId, { format: "metadata" })).messages);
    } catch (error) {
      // Deleted since it was listed.
      if (error instanceof ClientError && error.kind === "NOT_FOUND") return undefined;
      throw error;
    }
    const first = messages[0];
    const latest = messages.at(-1);
    if (!first || !latest) return undefined;
    const headers = await Promise.all(messages.map((message) => mimeHeaders(message.payload)));
    const from = headers.at(-1)?.from;
    const { htmlTextWithOmissions } = await import("../../web/keyless-http/keyless-http-web.js");
    return {
      id: threadId,
      mailboxId,
      subject: headers[0]!.subject,
      // Gmail's snippet is HTML-escaped.
      snippet: snippetOf((await htmlTextWithOmissions(latest.snippet, "script")).originalText),
      fromAddress: from?.address ?? "",
      fromName: from?.name ?? "",
      participants: [
        ...new Set(headers.flatMap(({ from }) => (from ? [from.name || from.address!] : []))),
      ],
      lastMessageId: latest.id,
      lastMessageAt: at(latest),
      messageCount: messages.length,
      unread: messages.some(isUnread),
      archived: isArchived(messages),
      hasSent: messages.some(isSent),
      // A listing reads headers only, which do not name files.
      hasAttachments: false,
      labelIds: [],
    };
  };

  return {
    async overview() {
      const [emailAddress, inbox] = await Promise.all([address(), get("/labels/INBOX")]);
      return {
        address: emailAddress,
        unreadCount: z.object({ threadsUnread: z.number().default(0) }).parse(inbox).threadsUnread,
      };
    },

    async listThreads({ folder, search, limit }: ConnectedListInput) {
      const { threads } = ThreadListSchema.parse(
        await get("/threads", {
          maxResults: String(limit),
          q: search || FOLDERS[folder],
        }),
      );
      const summaries = await mapConcurrent(threads, PARALLEL_READS, ({ id }) => summary(id));
      return (
        summaries
          .filter((item) => item !== undefined)
          // The archived query matches single messages, so a thread back in the inbox drops here.
          .filter((item) => search || folder !== "archived" || item.archived)
          .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
      );
    },

    async getThread(threadId: string) {
      let messages: GmailMessage[];
      try {
        messages = visible((await readThread(threadId, { format: "full" })).messages);
      } catch (error) {
        if (error instanceof ClientError && error.kind === "NOT_FOUND") return null;
        throw error;
      }
      if (messages.length === 0) return null;
      const archived = isArchived(messages);
      const detail = await mapConcurrent(messages, PARALLEL_READS, (message) =>
        toMessage(threadId, message, archived),
      );
      return {
        id: threadId,
        mailboxId,
        subject: detail[0]!.subject,
        messages: detail,
        labels: [],
      };
    },

    async setThreadState(input: MailThreadStateInput) {
      const all = visible((await readThread(input.threadId, { format: "minimal" })).messages);
      const through = input.throughMessageId
        ? all.findIndex((message) => message.id === input.throughMessageId)
        : all.length - 1;
      if (through < 0) throw new ClientError("NOT_FOUND", "Message not found in thread");
      const messages = all.slice(0, through + 1);
      const received = messages.filter((message) => !isSent(message));
      let updated = 0;
      const modify = async (targets: GmailMessage[], add: boolean, label: string) => {
        if (targets.length === 0) return;
        await mailRequest(api, {
          method: "POST",
          path: `${BASE}/messages/batchModify`,
          body: {
            ids: targets.map(({ id }) => id),
            [add ? "addLabelIds" : "removeLabelIds"]: [label],
          },
        });
        updated = Math.max(updated, targets.length);
      };
      if (input.read !== undefined) {
        await modify(input.read ? messages : received, !input.read, "UNREAD");
      }
      if (input.archived !== undefined) {
        await modify(input.archived ? messages : received, !input.archived, "INBOX");
      }
      return { threadId: input.threadId, updated };
    },

    async send(draft: MailDraft) {
      const original = draft.inReplyToMessageId
        ? await readMessage(draft.inReplyToMessageId, { format: "metadata" })
        : undefined;
      const originalSubject = original ? (await mimeHeaders(original.payload)).subject : "";
      const subject =
        draft.subject ||
        (/^re:/i.test(originalSubject) || !original ? originalSubject : `Re: ${originalSubject}`);
      const parent = header(original?.payload, "Message-ID");
      const references = [
        ...header(original?.payload, "References").split(/\s+/).filter(Boolean),
        ...(parent ? [parent] : []),
      ];
      const from = await address();
      const { default: nodemailer } = await import("nodemailer");
      const built = await nodemailer
        .createTransport({ streamTransport: true, buffer: true, newline: "windows" })
        .sendMail({
          from,
          to: draft.to,
          cc: draft.cc,
          subject,
          text: draft.text,
          ...(parent ? { inReplyTo: parent, references } : {}),
        });
      const sent = z.object({ id: z.string(), threadId: z.string() }).parse(
        await deliver(api, {
          method: "POST",
          path: `${BASE}/messages/send`,
          body: {
            raw: (built.message as Buffer).toString("base64url"),
            ...(original?.threadId ? { threadId: original.threadId } : {}),
          },
        }),
      );
      return {
        id: sent.id,
        threadId: sent.threadId,
        messageId: null,
        from,
        to: draft.to,
        cc: draft.cc ?? [],
      };
    },

    async attachment(messageId: string, partId: string) {
      const message = await readMessage(messageId, { format: "full" });
      const part = leaves(message.payload).find((item) => item.partId === partId);
      if (!part?.filename || !part.body) {
        throw new ClientError("NOT_FOUND", "That file is no longer there.");
      }
      requireAttachmentSize(part.body.size ?? 0);
      // Gmail's file ids change between reads, so the part is found again and its id used now.
      const data =
        part.body.data ??
        (await attachmentData(messageId, part.body.attachmentId!, ATTACHMENT_RESPONSE_MAX_BYTES));
      return {
        name: part.filename,
        mimeType: part.mimeType || "application/octet-stream",
        contentBase64: Buffer.from(data, "base64url").toString("base64"),
      };
    },
  };
}
