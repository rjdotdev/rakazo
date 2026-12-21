import { sanitizeHeaderValue } from "@rakazo/core";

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

let composerDeps:
  | Promise<{
      MailComposer: typeof import("nodemailer/lib/mail-composer").default;
      mimeFuncs: typeof import("nodemailer/lib/mime-funcs");
    }>
  | undefined;

function loadComposerDeps() {
  composerDeps ??= Promise.all([
    import("nodemailer/lib/mail-composer"),
    import("nodemailer/lib/mime-funcs"),
  ]).then(([composerModule, mimeFuncsModule]) => ({
    MailComposer: composerModule.default,
    mimeFuncs: mimeFuncsModule,
  }));
  return composerDeps;
}

function isPrintableAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < ASCII_SPACE || code > ASCII_PRINTABLE_MAX) return false;
  }
  return true;
}

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

function isMimeTokenChar(code: number): boolean {
  if (isAsciiAlphaNum(code)) return true;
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

function escapeQuotedString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function stripAddressDelimiters(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "<" || ch === ">" || ch === '"' || ch === "," || ch === ";" || ch === " ") continue;
    out += ch;
  }
  return out;
}

function parseQuotedLocalPart(clean: string): { local: string; domain: string } | null {
  if (!clean.startsWith('"')) return null;
  let inner = "";
  let closedAt = -1;
  for (let i = 1; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (ch === "\\" && i + 1 < clean.length) {
      inner += clean[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '"') {
      closedAt = i;
      break;
    }
    inner += ch;
  }
  if (closedAt === -1 || clean[closedAt + 1] !== "@") return null;
  return { local: inner, domain: clean.slice(closedAt + 2) };
}

/** Remove header controls without collapsing repeated spaces inside quoted local parts. */
function sanitizeAddressInput(value: string): string {
  let out = "";
  let inQuotes = false;
  let pendingSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (inQuotes && code === 0x5c && i + 1 < value.length) {
      const nextCode = value.charCodeAt(i + 1);
      if (nextCode === ASCII_CR || nextCode === ASCII_LF || nextCode === ASCII_TAB) {
        out += " ";
      } else if (nextCode >= ASCII_SPACE && nextCode !== ASCII_DEL) {
        out += `\\${value[i + 1]!}`;
      }
      i += 1;
      continue;
    }
    if (code === ASCII_CR || code === ASCII_LF) {
      if (code === ASCII_CR && value.charCodeAt(i + 1) === ASCII_LF) i += 1;
      if (inQuotes) out += " ";
      else if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (code === ASCII_TAB || code === ASCII_SPACE) {
      if (inQuotes) out += " ";
      else if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (code < ASCII_SPACE || code === ASCII_DEL) continue;
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    const ch = value[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    out += ch;
  }
  return out;
}

function sanitizeAddressToken(raw: string): string {
  const clean = sanitizeAddressInput(raw);
  if (!clean) return "";
  const quoted = parseQuotedLocalPart(clean);
  if (quoted) {
    const domain = stripAddressDelimiters(quoted.domain);
    return domain ? `"${escapeQuotedString(quoted.local)}"@${domain}` : "";
  }
  return stripAddressDelimiters(clean);
}

function formatMailbox(
  address: string,
  name: string | null | undefined,
  encodeWords: (str: string) => string,
): string {
  const cleanAddress = sanitizeAddressToken(address);
  if (!cleanAddress) return "";
  const cleanName = name ? sanitizeHeaderValue(name) : "";
  if (!cleanName) return cleanAddress;
  if (isPrintableAscii(cleanName)) {
    return `"${escapeQuotedString(cleanName)}" <${cleanAddress}>`;
  }
  // RFC 2047 forbids enclosing encoded-words in double quotes.
  return `${encodeWords(cleanName)} <${cleanAddress}>`;
}

function findAngleAddress(clean: string): { open: number; close: number } | null {
  let inQuotes = false;
  let open = -1;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes && ch === "\\" && i + 1 < clean.length) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === "<") open = i;
    else if (ch === ">" && open !== -1) return { open, close: i };
  }
  return null;
}

function formatAddressEntry(raw: string, encodeWords: (str: string) => string): string {
  const clean = sanitizeAddressInput(raw);
  if (!clean) return "";
  const angle = findAngleAddress(clean);
  if (angle) {
    const name = clean.slice(0, angle.open).trim();
    const unquoted =
      name.length >= 2 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name;
    return formatMailbox(clean.slice(angle.open + 1, angle.close), unquoted, encodeWords);
  }
  return formatMailbox(clean, null, encodeWords);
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

function splitTopHeaders(raw: string): { headers: string[]; body: string } {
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
  return { headers, body };
}

function headerName(headerLine: string): string {
  const colon = headerLine.indexOf(":");
  return colon === -1 ? "" : headerLine.slice(0, colon).toLowerCase();
}

/**
 * Compose a provider-neutral email message as an RFC 5322 `.eml` payload using Nodemailer's
 * offline `MailComposer`. File and URL reads are disabled, caller-supplied addresses retain
 * quoted local parts verbatim, and missing `Message-ID` or invalid `Date` values are omitted
 * rather than fabricated.
 */
export async function composeRfc5322Message(message: Rfc5322Message): Promise<string> {
  const { MailComposer, mimeFuncs } = await loadComposerDeps();
  const encodeWords = (value: string) => mimeFuncs.encodeWords(value, "B", 52);
  const validDate = parseValidDate(message.date);
  const messageId = message.messageId ? formatMessageId(message.messageId) : "";
  const inReplyTo = message.inReplyTo ? formatMessageId(message.inReplyTo) : "";
  const references = message.references
    ? message.references.map(formatMessageId).filter(Boolean)
    : [];
  const subject = sanitizeHeaderValue(message.subject);
  const hasHtml = typeof message.html === "string" && message.html.length > 0;
  const attachments = message.attachments ?? [];

  const composer = new MailComposer({
    disableFileAccess: true,
    disableUrlAccess: true,
    newline: "windows",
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

  const rawBuffer = await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((error, built) => {
      if (error) reject(error);
      else resolve(built);
    });
  });

  // Splice sanitized address headers outside MailComposer so quoted local parts containing
  // "<" or ">" survive verbatim, and drop any Date or Message-ID Nodemailer fabricated.
  const addressHeaders: string[] = [];
  const formattedFrom = formatMailbox(message.fromAddress, message.fromName, encodeWords);
  const formattedTo = message.to
    .map((entry) => formatAddressEntry(entry, encodeWords))
    .filter(Boolean)
    .join(", ");
  const formattedCc = (message.cc ?? [])
    .map((entry) => formatAddressEntry(entry, encodeWords))
    .filter(Boolean)
    .join(", ");
  if (formattedFrom) {
    addressHeaders.push(mimeFuncs.foldLines(`From: ${formattedFrom}`, HEADER_FOLD_LIMIT));
  }
  if (formattedTo) {
    addressHeaders.push(mimeFuncs.foldLines(`To: ${formattedTo}`, HEADER_FOLD_LIMIT));
  }
  if (formattedCc) {
    addressHeaders.push(mimeFuncs.foldLines(`Cc: ${formattedCc}`, HEADER_FOLD_LIMIT));
  }

  const { headers, body } = splitTopHeaders(rawBuffer.toString("utf8"));
  const kept = headers.filter((line) => {
    const name = headerName(line);
    if (name === "from" || name === "to" || name === "cc") return false;
    if (!messageId && name === "message-id") return false;
    if (!validDate && name === "date") return false;
    return true;
  });

  return `${[...addressHeaders, ...kept].join(CRLF)}${CRLF}${CRLF}${body}`;
}
