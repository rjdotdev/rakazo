import type { MailboxFacts } from "@rakazo/adapter-kit";
import { isRecord } from "@rakazo/core";
import { addsSignature, mailText, readInTime } from "../../../integrations/email-context.js";
import { composioOutgoingDraft } from "./composio-batch.js";

type Fields = Record<string, unknown>;

const MAX_MAIL_PARTS = 1_000;

/** How the connector reads the mailbox an email goes out from. */
interface ComposioMailbox {
  signal: AbortSignal;
  /** Runs one of the app's own reads on the account the email uses. */
  read(tool: string, args: Fields): Promise<unknown>;
  inputSchema(tool: string): Promise<Fields | undefined>;
}

/**
 * The signature and the answered email of one Gmail or Outlook call. Composio states no output
 * fields for these reads, so a result that does not fit counts as unread.
 */
export async function composioEmailContext(
  tool: string,
  args: Fields,
  mailbox: ComposioMailbox,
): Promise<MailboxFacts | undefined> {
  const descriptor = composioOutgoingDraft(tool);
  if (descriptor?.source === "Gmail" && descriptor.kind === "email") {
    const threadId = text(args.thread_id);
    const [sender, answered] = await Promise.all([
      gmailSender(tool, args, descriptor.extras?.signature ?? "", mailbox),
      threadId
        ? readInTime(mailbox.signal, newestInThread(threadId, mailbox)).then((read) => read ?? {})
        : undefined,
    ]);
    if (!answered) return sender;
    const link = new URL("https://mail.google.com/mail/");
    // A browser signed in to several accounts opens the one this email goes out from.
    if (sender.from) link.searchParams.set("authuser", sender.from);
    link.hash = `all/${encodeURIComponent(threadId!)}`;
    return { ...sender, answered: answered.subject ? { ...answered, link: link.href } : answered };
  }
  if (descriptor?.source === "Outlook" && descriptor.kind === "reply") {
    return {
      answered:
        (await readInTime(
          mailbox.signal,
          outlookMessage(args, mailbox, descriptor.toAll === true),
        )) ?? {},
    };
  }
  return undefined;
}

async function gmailSender(
  tool: string,
  args: Fields,
  signatureKey: string,
  { signal, read, inputSchema }: ComposioMailbox,
): Promise<Pick<MailboxFacts, "from" | "signature">> {
  const schema =
    args[signatureKey] == null ? await readInTime(signal, inputSchema(tool)) : undefined;
  if (!addsSignature(signatureKey, args, schema)) return { signature: null };
  const data = await readInTime(signal, read("GMAIL_LIST_SEND_AS", { user_id: "me" }));
  const chosen = text(args.from_email)?.toLowerCase();
  const sender = records(withField(data, "sendAs")?.sendAs).find(({ isPrimary, sendAsEmail }) =>
    chosen ? text(sendAsEmail)?.toLowerCase() === chosen : isPrimary === true,
  );
  const from = text(sender?.sendAsEmail);
  if (typeof sender?.signature !== "string") return { from, signature: {} };
  // One that is only an image is added too, but has no text to show.
  return {
    from,
    signature: sender.signature.trim()
      ? { text: mailText(sender.signature, true) || undefined }
      : null,
  };
}

async function newestInThread(
  threadId: string,
  { read }: ComposioMailbox,
): Promise<MailboxFacts["answered"]> {
  const data = await read("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", {
    user_id: "me",
    thread_id: threadId,
  });
  const thread = withField(data, "messages");
  // The newest message may be on a later page.
  if (!thread || thread.nextPageToken) return undefined;
  const messages = records(thread.messages)
    .filter(({ labelIds }) => !(Array.isArray(labelIds) && labelIds.includes("DRAFT")))
    .map((message) => ({ message, at: Date.parse(text(message.messageTimestamp) ?? "") }));
  if (!messages.length || messages.some(({ at }) => Number.isNaN(at))) return undefined;
  const { message } = messages.reduce((newest, next) => (next.at > newest.at ? next : newest));
  const body = text(message.messageText);
  return {
    subject: text(message.subject),
    from: text(message.sender),
    date: text(message.messageTimestamp),
    text: body && mailText(body, gmailIsHtml(message.payload)),
  };
}

/** Whether Gmail says the email has only an HTML text; undefined when it has both or says nothing. */
function gmailIsHtml(payload: unknown): boolean | undefined {
  const types = new Set<unknown>();
  const parts = [payload];
  for (let index = 0; index < parts.length && index < MAX_MAIL_PARTS; index += 1) {
    const part = parts[index];
    if (!isRecord(part)) continue;
    types.add(part.mimeType);
    if (Array.isArray(part.parts)) for (const inner of part.parts.slice(0, 100)) parts.push(inner);
  }
  const [plain, html] = [types.has("text/plain"), types.has("text/html")];
  return plain === html ? undefined : html;
}

async function outlookMessage(
  args: Fields,
  { read }: ComposioMailbox,
  toAll: boolean,
): Promise<MailboxFacts["answered"]> {
  const data = await read("OUTLOOK_GET_MESSAGE", {
    ...(args.user_id === undefined ? {} : { user_id: args.user_id }),
    message_id: args.message_id,
    select: [
      ...["subject", "from", "replyTo", "receivedDateTime", "body", "webLink"],
      ...(toAll ? ["toRecipients", "ccRecipients"] : []),
    ],
  });
  const message = withField(data, "subject");
  if (!message) return undefined;
  const from = outlookAddress(message.from);
  const replyTo = addresses(message.replyTo) ?? [];
  const everyone = [message.toRecipients, message.ccRecipients].map(addresses);
  const body = isRecord(message.body) ? message.body : {};
  const content = text(body.content);
  return {
    subject: text(message.subject),
    from: from?.shown,
    replyTo: toAll
      ? replyToAll(replyTo.length ? replyTo : from && [from.address], everyone)
      : replyTo.some((address) => address !== from?.address)
        ? replyTo
        : undefined,
    date: text(message.receivedDateTime),
    text: content && mailText(content, body.contentType === "html"),
    link: text(message.webLink),
  };
}

/** Everyone a reply to all reaches, or undefined when one of them could not be read. */
function replyToAll(sender: string[] | undefined, others: Array<string[] | undefined>) {
  if (!sender || others.some((list) => !list)) return undefined;
  const all = [sender, ...others].flatMap((list) => list ?? []);
  return [...new Map(all.map((address) => [address.toLowerCase(), address])).values()];
}

/** Undefined when the list is missing or holds an entry without an address. */
function addresses(list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const found = list.flatMap((entry) => outlookAddress(entry)?.address ?? []);
  return found.length === list.length ? found : undefined;
}

function outlookAddress(value: unknown) {
  const entry = isRecord(value) && isRecord(value.emailAddress) ? value.emailAddress : {};
  const address = text(entry.address);
  const name = text(entry.name);
  if (!address) return undefined;
  return { address, shown: name && name !== address ? `${name} <${address}>` : address };
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The result, or the service's own answer inside it, that holds a field. */
function withField(data: unknown, field: string): Fields | undefined {
  if (!isRecord(data)) return undefined;
  return field in data ? data : withField(data.response_data ?? data.data, field);
}
