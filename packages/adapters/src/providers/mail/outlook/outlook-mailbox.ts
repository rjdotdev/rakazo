import type {
  ConnectedApi,
  ConnectedApiRequest,
  MailDraft,
  MailMessage,
  MailThreadStateInput,
  MailThreadSummary,
} from "@rakazo/adapter-kit";
import { ClientError, mapConcurrent } from "@rakazo/core";
import { z } from "zod";
import type { ConnectedListInput, ConnectedMailbox } from "../../../mail/connected-mailbox.js";
import {
  ATTACHMENT_RESPONSE_MAX_BYTES,
  bodyText,
  deliver,
  mailRequest,
  requireAttachmentSize,
  snippetOf,
} from "../../../mail/connected-mailbox.js";

const BASE = "/v1.0/me";
/** Keeps a message's id when it moves between folders. */
const IMMUTABLE_IDS = { Prefer: 'IdType="ImmutableId"' };
/** Messages one listing groups into conversations. */
const LIST_PAGE = "100";
/** Graph serves four requests at once for one app and mailbox. */
const PARALLEL_REQUESTS = 4;
const FILE_ATTACHMENT = "#microsoft.graph.fileAttachment";

const address = z.object({
  emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() }),
});

const MessageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  internetMessageId: z.string().nullish(),
  subject: z.string().nullish(),
  bodyPreview: z.string().nullish(),
  body: z.object({ contentType: z.string(), content: z.string() }).optional(),
  from: address.nullish(),
  toRecipients: z.array(address).default([]),
  ccRecipients: z.array(address).default([]),
  replyTo: z.array(address).default([]),
  receivedDateTime: z.string(),
  isRead: z.boolean().default(true),
  isDraft: z.boolean().default(false),
  hasAttachments: z.boolean().default(false),
  parentFolderId: z.string().optional(),
  attachments: z
    .array(
      z.object({
        "@odata.type": z.string().optional(),
        id: z.string(),
        name: z.string().nullish(),
        contentType: z.string().nullish(),
        size: z.number().optional(),
        isInline: z.boolean().optional(),
      }),
    )
    .default([]),
});
type GraphMessage = z.infer<typeof MessageSchema>;

const PageSchema = z.object({
  value: z.array(MessageSchema),
  "@odata.nextLink": z.string().optional(),
});

const SELECT =
  "id,conversationId,internetMessageId,subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,isRead,isDraft,hasAttachments,parentFolderId";

const segment = encodeURIComponent;
const addresses = (list: GraphMessage["toRecipients"]) =>
  list.flatMap(({ emailAddress }) => (emailAddress.address ? [emailAddress.address] : []));
const recipients = (list: readonly string[]) =>
  list.map((item) => ({ emailAddress: { address: item } }));
const byTime = (a: GraphMessage, b: GraphMessage) =>
  a.receivedDateTime.localeCompare(b.receivedDateTime);

export function outlookMailbox(api: ConnectedApi, mailboxId: string): ConnectedMailbox {
  const request = (input: ConnectedApiRequest) =>
    mailRequest(api, {
      ...input,
      path: `${BASE}${input.path}`,
      headers: IMMUTABLE_IDS,
    });
  const get = (path: string, query?: Record<string, string>, maxBytes?: number) =>
    request({ method: "GET", path, query, maxBytes });

  const folderId = async (name: "inbox" | "sentitems" | "archive" | "deleteditems") =>
    z.object({ id: z.string() }).parse(await get(`/mailFolders/${name}`, { $select: "id" })).id;

  const folderIds = async () => {
    const [sent, archive, deleted] = await Promise.all([
      folderId("sentitems"),
      folderId("archive"),
      folderId("deleteditems"),
    ]);
    return { sent, archive, deleted };
  };
  type Folders = Awaited<ReturnType<typeof folderIds>>;

  const conversation = async (
    conversationId: string,
    query: Record<string, string>,
    folders: Folders,
  ) => {
    const page = PageSchema.parse(
      await get("/messages", {
        ...query,
        $filter: `conversationId eq '${conversationId.replaceAll("'", "''")}'`,
        $top: "50",
      }),
    );
    if (page["@odata.nextLink"]) {
      throw new ClientError(
        "UNPROCESSABLE_CONTENT",
        "This conversation is too long to open here. Open it in your email app.",
      );
    }
    return page.value
      .filter((message) => !message.isDraft && message.parentFolderId !== folders.deleted)
      .sort(byTime);
  };

  const summaries = (messages: GraphMessage[], folders: Folders): MailThreadSummary[] => {
    const threads = new Map<string, GraphMessage[]>();
    for (const message of messages.filter((item) => !item.isDraft).sort(byTime)) {
      const group = threads.get(message.conversationId);
      if (group) group.push(message);
      else threads.set(message.conversationId, [message]);
    }
    return [...threads].map(([threadId, group]) => {
      const latest = group.at(-1)!;
      const from = latest.from?.emailAddress;
      return {
        id: threadId,
        mailboxId,
        subject: group[0]!.subject ?? "",
        snippet: snippetOf(latest.bodyPreview ?? ""),
        fromAddress: from?.address ?? "",
        fromName: from?.name ?? "",
        participants: [
          ...new Set(
            group.flatMap(({ from }) => {
              const name = from?.emailAddress.name || from?.emailAddress.address;
              return name ? [name] : [];
            }),
          ),
        ],
        lastMessageId: latest.id,
        lastMessageAt: latest.receivedDateTime,
        messageCount: group.length,
        unread: group.some((m) => !m.isRead && m.parentFolderId !== folders.sent),
        // Archived when something was received and filed, and nothing received is elsewhere.
        archived:
          group.some((m) => m.parentFolderId === folders.archive) &&
          group.every(
            (m) => m.parentFolderId === folders.archive || m.parentFolderId === folders.sent,
          ),
        hasSent: group.some((m) => m.parentFolderId === folders.sent),
        hasAttachments: group.some((m) => m.hasAttachments),
        labelIds: [],
      };
    });
  };

  const toMessage = async (message: GraphMessage, folders: Folders, archived: boolean) => {
    const html = message.body?.contentType.toLowerCase() === "html";
    const sent = message.parentFolderId === folders.sent;
    return {
      id: message.id,
      threadId: message.conversationId,
      mailboxId,
      messageId: message.internetMessageId ?? null,
      references: [],
      fromAddress: message.from?.emailAddress.address ?? "",
      fromName: message.from?.emailAddress.name ?? "",
      to: addresses(message.toRecipients),
      cc: addresses(message.ccRecipients),
      ...(message.replyTo.length ? { replyTo: addresses(message.replyTo) } : {}),
      subject: message.subject ?? "",
      text: await bodyText(
        html ? undefined : message.body?.content,
        html ? message.body?.content : undefined,
      ),
      sent,
      readAt: message.isRead || sent ? message.receivedDateTime : null,
      archivedAt: archived ? message.receivedDateTime : null,
      receivedAt: message.receivedDateTime,
      attachments: message.attachments
        .filter((file) => !file.isInline)
        .map((file) => ({
          // Only files have bytes to open; attached items and cloud links show by name.
          ...(file["@odata.type"] === FILE_ATTACHMENT ? { id: file.id } : {}),
          name: file.name ?? "",
          mimeType: file.contentType ?? undefined,
          size: file.size,
        })),
      labelIds: [],
    } satisfies MailMessage;
  };

  return {
    async overview() {
      const [me, inbox] = await Promise.all([
        get("", { $select: "mail,userPrincipalName" }),
        get("/mailFolders/inbox", { $select: "unreadItemCount" }),
      ]);
      const profile = z
        .object({ mail: z.string().nullish(), userPrincipalName: z.string() })
        .parse(me);
      return {
        address: profile.mail || profile.userPrincipalName,
        unreadCount: z.object({ unreadItemCount: z.number().default(0) }).parse(inbox)
          .unreadItemCount,
      };
    },

    async listThreads({ folder, search, limit }: ConnectedListInput) {
      const name = { inbox: "inbox", unread: "inbox", sent: "sentitems", archived: "archive" };
      const [folders, data] = await Promise.all([
        folderIds(),
        search
          ? get("/messages", {
              $search: `"${search.replace(/["\\]/g, "\\$&")}"`,
              $select: `${SELECT},bodyPreview`,
              $top: LIST_PAGE,
            })
          : get(`/mailFolders/${name[folder]}/messages`, {
              $select: `${SELECT},bodyPreview`,
              $top: LIST_PAGE,
              $orderby: "receivedDateTime desc",
              // Graph sorts a filtered list only when the sort field leads the filter.
              ...(folder === "unread"
                ? { $filter: "receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false" }
                : {}),
            }),
      ]);
      const listed = PageSchema.parse(data).value.filter(
        (message) => !message.isDraft && message.parentFolderId !== folders.deleted,
      );
      const found = summaries(listed, folders)
        .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
        .slice(0, limit);
      // A folder holds only its part of a conversation, so each one is read across folders.
      const whole = await mapConcurrent(found, PARALLEL_REQUESTS, async (summary) => {
        try {
          return summaries(
            await conversation(summary.id, { $select: `${SELECT},bodyPreview` }, folders),
            folders,
          )[0];
        } catch (error) {
          // Too long to read in one request: the listed part still shows.
          if (error instanceof ClientError && error.kind === "UNPROCESSABLE_CONTENT")
            return summary;
          throw error;
        }
      });
      return whole
        .filter((item) => item !== undefined)
        .filter((item) => search || folder !== "archived" || item.archived)
        .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    },

    async getThread(threadId: string) {
      const folders = await folderIds();
      const messages = await conversation(
        threadId,
        {
          $select: `${SELECT},body`,
          $expand: "attachments($select=id,name,contentType,size,isInline)",
        },
        folders,
      );
      if (messages.length === 0) return null;
      const archived = summaries(messages, folders)[0]!.archived;
      const detail = await Promise.all(
        messages.map((message) => toMessage(message, folders, archived)),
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
      const folders = await folderIds();
      const all = await conversation(input.threadId, { $select: SELECT }, folders);
      const through = input.throughMessageId
        ? all.findIndex((message) => message.id === input.throughMessageId)
        : all.length - 1;
      if (through < 0) throw new ClientError("NOT_FOUND", "Message not found in thread");
      const messages = all.slice(0, through + 1);
      const received = messages.filter((message) => message.parentFolderId !== folders.sent);
      let updated = 0;
      // Every started write finishes before a failure returns, so what changed can be announced.
      const writeAll = async (
        targets: GraphMessage[],
        write: (message: GraphMessage) => Promise<unknown>,
      ) => {
        const failures = await mapConcurrent(targets, PARALLEL_REQUESTS, (message) =>
          write(message).then(
            () => undefined,
            (error: unknown) => error,
          ),
        );
        const failure = failures.find((error) => error !== undefined);
        if (failure) throw failure;
      };
      if (input.read !== undefined) {
        const targets = received.filter((message) => message.isRead !== input.read);
        await writeAll(targets, (message) =>
          request({
            method: "PATCH",
            path: `/messages/${segment(message.id)}`,
            body: { isRead: input.read },
          }),
        );
        updated = targets.length;
      }
      if (input.archived !== undefined) {
        // Only mail in the inbox is filed away, and only archived mail comes back.
        const from = input.archived ? await folderId("inbox") : folders.archive;
        const targets = received.filter((message) => message.parentFolderId === from);
        await writeAll(targets, (message) =>
          request({
            method: "POST",
            path: `/messages/${segment(message.id)}/move`,
            body: { destinationId: input.archived ? "archive" : "inbox" },
          }),
        );
        updated = Math.max(updated, targets.length);
      }
      return { threadId: input.threadId, updated };
    },

    async send(draft: MailDraft) {
      const fields = {
        toRecipients: recipients(draft.to),
        ccRecipients: recipients(draft.cc ?? []),
        body: { contentType: "Text", content: draft.text },
        ...(draft.subject ? { subject: draft.subject } : {}),
      };
      const Draft = z.object({
        id: z.string(),
        conversationId: z.string(),
        internetMessageId: z.string().nullish(),
      });
      const { address: from } = await this.overview();
      // A reply draft made from the original carries its threading headers and conversation.
      const created = Draft.parse(
        draft.inReplyToMessageId
          ? await request({
              method: "POST",
              path: `/messages/${segment(draft.inReplyToMessageId)}/createReply`,
            })
          : await request({ method: "POST", path: "/messages", body: fields }),
      );
      if (draft.inReplyToMessageId) {
        await request({ method: "PATCH", path: `/messages/${segment(created.id)}`, body: fields });
      }
      await deliver(api, {
        method: "POST",
        path: `${BASE}/messages/${segment(created.id)}/send`,
        headers: IMMUTABLE_IDS,
      });
      return {
        id: created.id,
        threadId: created.conversationId,
        messageId: created.internetMessageId ?? null,
        from,
        to: draft.to,
        cc: draft.cc ?? [],
      };
    },

    async attachment(messageId: string, attachmentId: string) {
      const path = `/messages/${segment(messageId)}/attachments/${segment(attachmentId)}`;
      const file = z
        .object({ size: z.number().default(0) })
        .parse(await get(path, { $select: "name,contentType,size" }));
      requireAttachmentSize(file.size);
      const content = z
        .object({
          name: z.string().nullish(),
          contentType: z.string().nullish(),
          contentBytes: z.string().optional(),
        })
        .parse(await get(path, undefined, ATTACHMENT_RESPONSE_MAX_BYTES));
      if (content.contentBytes === undefined) {
        throw new ClientError("UNPROCESSABLE_CONTENT", "Open this item in your email app.");
      }
      return {
        name: content.name || "attachment",
        mimeType: content.contentType || "application/octet-stream",
        contentBase64: content.contentBytes,
      };
    },
  };
}
