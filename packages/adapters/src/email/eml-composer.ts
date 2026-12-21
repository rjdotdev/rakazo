import { sanitizeHeaderValue } from "@rakazo/core";
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";
import * as mimeFuncs from "nodemailer/lib/mime-funcs";

const CRLF = "\r\n";
const HEADER_FOLD_LIMIT = 78;
const DEFAULT_ATTACHMENT_FILENAME = "attachment";
const DEFAULT_ATTACHMENT_MIME_TYPE = "application/octet-stream";
const ASCII_SPACE = 0x20;
const ASCII_TAB = 0x09;
const ASCII_CR = 0x0d;
const ASCII_LF = 0x0a;
const ASCII_DEL = 0x7f;
const ASCII_PRINTABLE_MAX = 0x7e;

export type Rfc5322Attachment = {
  filename: string;
  mimeType: string;
  content: Uint8Array;
};

type Rfc5322Message = {
  messageId?: string | null;
  inReplyTo?: string | null;
  references?: readonly string[];
  fromAddress: string;
  fromName?: string | null;
  to: readonly string[];
  cc?: readonly string[];
  subject: string;
  date: Date | string;
  text: string;
  html?: string | null;
  attachments?: readonly Rfc5322Attachment[];
};

function isPrintableAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < ASCII_SPACE || code > ASCII_PRINTABLE_MAX) return false;
  }
  return true;
}

function isMimeTokenChar(code: number): boolean {
  if (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  ) {
    return true;
  }
  return "!#$%&'*+-.^_`|~".includes(String.fromCharCode(code));
}

function sanitizeMimeType(raw: string): string {
  const clean = sanitizeHeaderValue(raw).toLowerCase();
  const slash = clean.indexOf("/");
  if (slash <= 0 || slash === clean.length - 1 || clean.indexOf("/", slash + 1) !== -1) {
    return DEFAULT_ATTACHMENT_MIME_TYPE;
  }
  for (let i = 0; i < clean.length; i += 1) {
    if (i === slash) continue;
    if (!isMimeTokenChar(clean.charCodeAt(i))) return DEFAULT_ATTACHMENT_MIME_TYPE;
  }
  return clean;
}

function sanitizeAttachmentFilename(raw: string): string {
  return (
    sanitizeHeaderValue(raw).replaceAll("/", "_").replaceAll("\\", "_") ||
    DEFAULT_ATTACHMENT_FILENAME
  );
}

/** Strip header control characters while keeping repeated spaces inside quoted local parts. */
function stripHeaderControls(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === ASCII_CR || code === ASCII_LF || code === ASCII_TAB) {
      if (code === ASCII_CR && value.charCodeAt(i + 1) === ASCII_LF) i += 1;
      out += " ";
      continue;
    }
    if (code < ASCII_SPACE || code === ASCII_DEL) continue;
    out += value[i]!;
  }
  return out;
}

function hasQuotedAngle(value: string): boolean {
  return value.includes('"') && (value.includes("<") || value.includes(">"));
}

function formatExceptionMailbox(
  address: string,
  name: string,
  encodeWords: (str: string) => string,
): string {
  const cleanAddress = stripHeaderControls(address).trim();
  if (!cleanAddress) return "";
  const cleanName = sanitizeHeaderValue(name);
  if (!cleanName) return `<${cleanAddress}>`;
  // RFC 2047 forbids enclosing encoded-words in double quotes.
  const formattedName = isPrintableAscii(cleanName)
    ? JSON.stringify(cleanName)
    : encodeWords(cleanName);
  return `${formattedName} <${cleanAddress}>`;
}

function formatAddressListOverride(
  header: "To" | "Cc",
  entries: readonly string[],
  encodeWords: (str: string) => string,
): string | null {
  if (!entries.some(hasQuotedAngle)) return null;
  const parsed = entries.flatMap((entry) => addressparser(entry, { flatten: true }));
  if (!parsed.some((item) => item.address.includes("<") || item.address.includes(">"))) {
    return null;
  }
  const formatted = parsed
    .map((item) => formatExceptionMailbox(item.address, item.name, encodeWords))
    .filter(Boolean)
    .join(", ");
  return formatted ? mimeFuncs.foldLines(`${header}: ${formatted}`, HEADER_FOLD_LIMIT) : null;
}

function formatMessageId(raw: string): string {
  const clean = sanitizeHeaderValue(raw);
  let inner = "";
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (ch === "<" || ch === ">" || ch === " ") continue;
    inner += ch;
  }
  return inner ? `<${inner}>` : "";
}

function parseValidDate(input: Date | string): Date | undefined {
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function rewriteTopHeaders(
  raw: string,
  dropNames: ReadonlySet<string>,
  prepend: readonly string[],
): string {
  const sep = raw.indexOf(CRLF + CRLF);
  const block = sep === -1 ? raw : raw.slice(0, sep);
  const body = sep === -1 ? "" : raw.slice(sep + 4);
  const headers: string[] = [];
  for (const line of block.split(CRLF)) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && headers.length > 0) {
      headers[headers.length - 1] += `${CRLF}${line}`;
    } else if (line) {
      headers.push(line);
    }
  }
  const kept = headers.filter((line) => {
    const colon = line.indexOf(":");
    return colon === -1 || !dropNames.has(line.slice(0, colon).toLowerCase());
  });
  return `${[...prepend, ...kept].join(CRLF)}${CRLF}${CRLF}${body}`;
}

/**
 * Compose a provider-neutral email message as an RFC 5322 `.eml` payload using Nodemailer's
 * offline `MailComposer`. File and URL reads are disabled. Ordinary headers and MIME encoding
 * flow straight through Nodemailer; only demonstrated exceptions (quoted local parts containing
 * `<` or `>`, missing `Message-ID` or invalid `Date`, header control characters, and safe
 * attachment metadata) are handled locally.
 */
export async function composeRfc5322Message(message: Rfc5322Message): Promise<string> {
  const encodeWords = (value: string) => mimeFuncs.encodeWords(value, "B", 52);
  const validDate = parseValidDate(message.date);
  const messageId = message.messageId ? formatMessageId(message.messageId) : "";
  const inReplyTo = message.inReplyTo ? formatMessageId(message.inReplyTo) : "";
  const references = message.references
    ? message.references.map(formatMessageId).filter(Boolean)
    : [];
  const subject = sanitizeHeaderValue(message.subject);
  const fromAddress = stripHeaderControls(message.fromAddress).trim();
  const fromName = message.fromName ? sanitizeHeaderValue(message.fromName) : "";
  const to = message.to.map((entry) => stripHeaderControls(entry).trim()).filter(Boolean);
  const cc = (message.cc ?? []).map((entry) => stripHeaderControls(entry).trim()).filter(Boolean);
  const hasHtml = typeof message.html === "string" && message.html.length > 0;
  const attachments = message.attachments ?? [];

  const composer = new MailComposer({
    disableFileAccess: true,
    disableUrlAccess: true,
    newline: "windows",
    textEncoding: "B",
    ...(fromAddress ? { from: { name: fromName, address: fromAddress } } : {}),
    ...(to.length > 0 ? { to } : {}),
    ...(cc.length > 0 ? { cc } : {}),
    ...(validDate ? { date: validDate } : {}),
    ...(messageId ? { messageId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references.length > 0 ? { references } : {}),
    ...(subject ? { subject } : {}),
    text: message.text,
    ...(hasHtml ? { html: message.html! } : {}),
    ...(attachments.length > 0
      ? {
          attachments: attachments.map((item) => ({
            filename: sanitizeAttachmentFilename(item.filename),
            contentType: sanitizeMimeType(item.mimeType),
            content: Buffer.from(item.content),
            encoding: "base64",
            contentDisposition: "attachment",
          })),
        }
      : {}),
  });

  const raw = (await composer.compile().build()).toString("utf8");

  // MimeNode._normalizeAddress strips "<" and ">" even inside quoted local parts, and
  // FORMATTED_HEADERS ignores prepared overrides for From/To/Cc/Date; MailComposer also
  // fabricates Message-ID and Date when absent. Only touch top headers for those exceptions.
  const dropNames = new Set<string>();
  const overrides: string[] = [];
  if (fromAddress && hasQuotedAngle(fromAddress)) {
    const formattedFrom = formatExceptionMailbox(fromAddress, fromName, encodeWords);
    if (formattedFrom) {
      dropNames.add("from");
      overrides.push(mimeFuncs.foldLines(`From: ${formattedFrom}`, HEADER_FOLD_LIMIT));
    }
  }
  for (const [header, entries] of [
    ["To", to],
    ["Cc", cc],
  ] as const) {
    const override = formatAddressListOverride(header, entries, encodeWords);
    if (override) {
      dropNames.add(header.toLowerCase());
      overrides.push(override);
    }
  }
  if (!messageId) dropNames.add("message-id");
  if (!validDate) dropNames.add("date");

  return dropNames.size > 0 ? rewriteTopHeaders(raw, dropNames, overrides) : raw;
}
