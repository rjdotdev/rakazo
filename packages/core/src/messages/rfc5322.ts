import { bytesToBase64 } from "../calls/voice-response.js";

const CRLF = "\r\n";
const HEADER_SOFT_LINE_LIMIT = 78;
const BODY_ASCII_MAX_LINE_LENGTH = 998;
const BASE64_LINE_LENGTH = 76;
// RFC 2047 limits each encoded-word to 75 chars: "=?UTF-8?B?" (10) + "?=" (2) leaves 63 base64
// chars, so at most 45 raw UTF-8 bytes fit per chunk (45 / 3 * 4 = 60).
const ENCODED_WORD_MAX_BYTES = 45;
const FILENAME_MAX_LENGTH = 80;
const MAX_BOUNDARY_ATTEMPTS = 100;
const DEFAULT_EML_STEM = "message";
const DEFAULT_ATTACHMENT_FILENAME = "attachment";
const DEFAULT_ATTACHMENT_MIME_TYPE = "application/octet-stream";
const EML_EXTENSION = ".eml";
const ASCII_SPACE = 0x20;
const ASCII_TAB = 0x09;
const ASCII_CR = 0x0d;
const ASCII_LF = 0x0a;
const ASCII_DEL = 0x7f;
const ASCII_PRINTABLE_MAX = 0x7e;

const utf8Encoder = new TextEncoder();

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

function sanitizeHeaderValue(value: string): string {
  let out = "";
  let pendingSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === ASCII_CR || code === ASCII_LF || code === ASCII_TAB || code === ASCII_SPACE) {
      if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (code < ASCII_SPACE || code === ASCII_DEL) {
      continue;
    }
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += value[i]!;
  }
  return out;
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
  const ch = String.fromCharCode(code);
  return "!#$%&'*+-.^_`|~".includes(ch);
}

function encodeMimeWords(value: string): string {
  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const char of value) {
    const charBytes = utf8Encoder.encode(char).byteLength;
    if (chunk.length > 0 && chunkBytes + charBytes > ENCODED_WORD_MAX_BYTES) {
      words.push(`=?UTF-8?B?${bytesToBase64(utf8Encoder.encode(chunk))}?=`);
      chunk = char;
      chunkBytes = charBytes;
    } else {
      chunk += char;
      chunkBytes += charBytes;
    }
  }
  if (chunk.length > 0) {
    words.push(`=?UTF-8?B?${bytesToBase64(utf8Encoder.encode(chunk))}?=`);
  }
  return words.join(`${CRLF} `);
}

function encodeHeaderText(raw: string): string {
  const clean = sanitizeHeaderValue(raw);
  if (!clean) return "";
  return isPrintableAscii(clean) ? clean : encodeMimeWords(clean);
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

function formatMailbox(address: string, name?: string | null): string {
  const cleanAddress = sanitizeAddressToken(address);
  if (!cleanAddress) return "";
  const cleanName = name ? sanitizeHeaderValue(name) : "";
  if (!cleanName) return cleanAddress;
  if (isPrintableAscii(cleanName)) {
    return `"${escapeQuotedString(cleanName)}" <${cleanAddress}>`;
  }
  // RFC 2047 forbids enclosing encoded-words in double quotes.
  return `${encodeMimeWords(cleanName)} <${cleanAddress}>`;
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

function formatAddressEntry(raw: string): string {
  const clean = sanitizeAddressInput(raw);
  if (!clean) return "";
  const angle = findAngleAddress(clean);
  if (angle) {
    const name = clean.slice(0, angle.open).trim();
    const unquoted =
      name.length >= 2 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name;
    return formatMailbox(clean.slice(angle.open + 1, angle.close), unquoted);
  }
  return formatMailbox(clean);
}

function formatAddressList(addresses: readonly string[]): string {
  return addresses.map(formatAddressEntry).filter(Boolean).join(", ");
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

function formatRfc5322Date(input: Date | string): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  const utc = date.toUTCString();
  return utc.endsWith(" GMT") ? `${utc.slice(0, -3)}+0000` : utc;
}

function foldSingleLine(line: string): string {
  if (line.length <= HEADER_SOFT_LINE_LIMIT) return line;
  const segments: string[] = [];
  let rest = line;
  while (rest.length > HEADER_SOFT_LINE_LIMIT) {
    const breakAt = rest.lastIndexOf(" ", HEADER_SOFT_LINE_LIMIT);
    const minBreak = segments.length === 0 ? 1 : 2;
    if (breakAt < minBreak) {
      const nextSpace = rest.indexOf(" ", minBreak);
      if (nextSpace === -1) break;
      segments.push(rest.slice(0, nextSpace));
      rest = ` ${rest.slice(nextSpace + 1)}`;
      continue;
    }
    segments.push(rest.slice(0, breakAt));
    rest = ` ${rest.slice(breakAt + 1)}`;
  }
  segments.push(rest);
  return segments.join(CRLF);
}

function foldHeader(name: string, value: string): string {
  const preSplit = value.split(`${CRLF} `);
  const folded = preSplit.map((part, index) =>
    foldSingleLine(index === 0 ? `${name}: ${part}` : ` ${part}`),
  );
  return folded.join(CRLF);
}

function normalizeCrlf(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === ASCII_CR) {
      out += CRLF;
      if (text.charCodeAt(i + 1) === ASCII_LF) i += 1;
    } else if (code === ASCII_LF) {
      out += CRLF;
    } else {
      out += text[i]!;
    }
  }
  return out;
}

function needsBase64Transfer(normalized: string): boolean {
  let lineLength = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === ASCII_CR && normalized.charCodeAt(i + 1) === ASCII_LF) {
      lineLength = 0;
      i += 1;
      continue;
    }
    if (code === ASCII_TAB) {
      lineLength += 1;
    } else if (code < ASCII_SPACE || code >= ASCII_DEL) {
      return true;
    } else {
      lineLength += 1;
    }
    if (lineLength > BODY_ASCII_MAX_LINE_LENGTH) return true;
  }
  return false;
}

function wrapBase64(base64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += BASE64_LINE_LENGTH) {
    lines.push(base64.slice(i, i + BASE64_LINE_LENGTH));
  }
  return lines.join(CRLF);
}

function encodeBody(raw: string): { encoding: "7bit" | "base64"; body: string } {
  const normalized = normalizeCrlf(raw);
  if (!needsBase64Transfer(normalized)) {
    return { encoding: "7bit", body: normalized };
  }
  return {
    encoding: "base64",
    body: wrapBase64(bytesToBase64(utf8Encoder.encode(normalized))),
  };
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

function sanitizeAsciiStem(raw: string, maxLength: number): string {
  const clean = sanitizeHeaderValue(raw);
  let out = "";
  let pendingSep = false;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    const ch = clean[i]!;
    if (isAsciiAlphaNum(code) || ch === "." || ch === "_") {
      if (pendingSep && out.length > 0) out += "-";
      pendingSep = false;
      out += ch;
    } else if (ch === " " || ch === "-" || ch === "/" || ch === "\\") {
      if (out.length > 0) pendingSep = true;
    }
  }
  let start = 0;
  let end = out.length;
  while (start < end && (out[start] === "." || out[start] === "-")) start += 1;
  while (end > start && (out[end - 1] === "." || out[end - 1] === "-")) end -= 1;
  let trimmed = out.slice(start, end).slice(0, maxLength);
  while (trimmed.endsWith(".") || trimmed.endsWith("-")) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

/** Build a safe ASCII-only `.eml` download filename from an email subject or fallback id. */
export function sanitizeEmlFilename(subject: string, fallback = DEFAULT_EML_STEM): string {
  const cleaned = sanitizeHeaderValue(subject);
  const withoutExt = cleaned.toLowerCase().endsWith(EML_EXTENSION)
    ? cleaned.slice(0, -EML_EXTENSION.length)
    : cleaned;
  const stem =
    sanitizeAsciiStem(withoutExt, FILENAME_MAX_LENGTH) ||
    sanitizeAsciiStem(fallback, FILENAME_MAX_LENGTH) ||
    DEFAULT_EML_STEM;
  return `${stem}${EML_EXTENSION}`;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value)
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");
}

function createBoundary(label: string, haystack: string): string {
  for (let attempt = 0; attempt < MAX_BOUNDARY_ATTEMPTS; attempt += 1) {
    const token =
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID().replaceAll("-", "")
        : `${Date.now().toString(36)}_${attempt}`;
    const candidate = `rakazo_${label}_${token}`;
    if (!haystack.includes(candidate)) return candidate;
  }
  throw new Error("Could not generate a unique MIME boundary");
}

function formatTextEntity(
  mediaType: "text/plain" | "text/html",
  content: string,
): {
  headers: string[];
  body: string;
} {
  const encoded = encodeBody(content);
  return {
    headers: [
      `Content-Type: ${mediaType}; charset=UTF-8`,
      `Content-Transfer-Encoding: ${encoded.encoding}`,
    ],
    body: encoded.body,
  };
}

function formatExtendedParam(prefix: string, paramName: string, value: string): string {
  const encoded = encodeRfc5987(value);
  const single = `${prefix}; ${paramName}*=UTF-8''${encoded}`;
  if (single.length <= HEADER_SOFT_LINE_LIMIT) return single;

  const lines = [`${prefix};`];
  let cursor = 0;
  let partIndex = 0;
  while (cursor < encoded.length) {
    const label = ` ${paramName}*${partIndex}*=${partIndex === 0 ? "UTF-8''" : ""}`;
    const budget = Math.max(3, HEADER_SOFT_LINE_LIMIT - label.length - 1);
    let end = Math.min(encoded.length, cursor + budget);
    if (end < encoded.length) {
      // Never split a %XX percent-encoded octet across RFC 2231 continuation lines.
      if (encoded[end - 1] === "%") end -= 1;
      else if (end >= 2 && encoded[end - 2] === "%") end -= 2;
      if (end <= cursor) end = Math.min(encoded.length, cursor + 3);
    }
    const trailing = end < encoded.length ? ";" : "";
    lines.push(`${label}${encoded.slice(cursor, end)}${trailing}`);
    cursor = end;
    partIndex += 1;
  }
  return lines.join(CRLF);
}

function formatAttachmentPart(attachment: Rfc5322Attachment): string {
  const mimeType = sanitizeMimeType(attachment.mimeType);
  const safeName =
    sanitizeHeaderValue(attachment.filename).replaceAll("/", "_").replaceAll("\\", "_") ||
    DEFAULT_ATTACHMENT_FILENAME;
  const asciiName = sanitizeAsciiStem(safeName, FILENAME_MAX_LENGTH) || DEFAULT_ATTACHMENT_FILENAME;
  const needsExtendedName = !isPrintableAscii(safeName);
  const contentTypeBase = `Content-Type: ${mimeType}; name="${asciiName}"`;
  const dispositionBase = `Content-Disposition: attachment; filename="${asciiName}"`;
  const contentType = needsExtendedName
    ? formatExtendedParam(contentTypeBase, "name", safeName)
    : contentTypeBase;
  const disposition = needsExtendedName
    ? formatExtendedParam(dispositionBase, "filename", safeName)
    : dispositionBase;
  const body = wrapBase64(bytesToBase64(attachment.content));
  return [contentType, disposition, "Content-Transfer-Encoding: base64", "", body].join(CRLF);
}

/**
 * Serialize a provider-neutral email message into an RFC 5322 `.eml` payload.
 * Uses pure UTF-8/MIME encoding and strict CR/LF sanitization for all headers.
 */
export function serializeRfc5322Message(message: Rfc5322Message): string {
  const headers: string[] = [];
  const pushHeader = (name: string, value: string) => {
    if (!value) return;
    headers.push(foldHeader(name, value));
  };

  const formattedDate = formatRfc5322Date(message.date);
  const formattedFrom = formatMailbox(message.fromAddress, message.fromName);
  const formattedTo = formatAddressList(message.to);
  const formattedCc = message.cc ? formatAddressList(message.cc) : "";
  const formattedSubject = encodeHeaderText(message.subject);
  const formattedMessageId = message.messageId ? formatMessageId(message.messageId) : "";
  const formattedInReplyTo = message.inReplyTo ? formatMessageId(message.inReplyTo) : "";
  const formattedReferences = message.references
    ? message.references.map(formatMessageId).filter(Boolean).join(" ")
    : "";

  pushHeader("Date", formattedDate);
  pushHeader("From", formattedFrom);
  pushHeader("To", formattedTo);
  pushHeader("Cc", formattedCc);
  pushHeader("Subject", formattedSubject);
  pushHeader("Message-ID", formattedMessageId);
  pushHeader("In-Reply-To", formattedInReplyTo);
  pushHeader("References", formattedReferences);
  headers.push("MIME-Version: 1.0");

  const hasHtml = typeof message.html === "string" && message.html.length > 0;
  const attachments = message.attachments ?? [];

  if (attachments.length === 0 && !hasHtml) {
    const plain = formatTextEntity("text/plain", message.text);
    headers.push(...plain.headers);
    return `${headers.join(CRLF)}${CRLF}${CRLF}${plain.body}${CRLF}`;
  }

  let bodyHeaders: string[];
  let bodyContent: string;

  if (hasHtml) {
    const plain = formatTextEntity("text/plain", message.text);
    const html = formatTextEntity("text/html", message.html!);
    const plainPart = [...plain.headers, "", plain.body].join(CRLF);
    const htmlPart = [...html.headers, "", html.body].join(CRLF);
    const altBoundary = createBoundary("alt", `${plainPart}${CRLF}${htmlPart}`);
    bodyHeaders = [`Content-Type: multipart/alternative; boundary="${altBoundary}"`];
    bodyContent = [
      `--${altBoundary}`,
      plainPart,
      `--${altBoundary}`,
      htmlPart,
      `--${altBoundary}--`,
    ].join(CRLF);
  } else {
    const plain = formatTextEntity("text/plain", message.text);
    bodyHeaders = plain.headers;
    bodyContent = plain.body;
  }

  if (attachments.length === 0) {
    headers.push(...bodyHeaders);
    return `${headers.join(CRLF)}${CRLF}${CRLF}${bodyContent}${CRLF}`;
  }

  const primaryPart = [...bodyHeaders, "", bodyContent].join(CRLF);
  const attachmentParts = attachments.map(formatAttachmentPart);
  const mixedBoundary = createBoundary("mixed", [primaryPart, ...attachmentParts].join(CRLF));
  headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
  const parts = [primaryPart, ...attachmentParts];
  const mixedBody = [
    ...parts.map((part) => `--${mixedBoundary}${CRLF}${part}`),
    `--${mixedBoundary}--`,
  ].join(CRLF);
  return `${headers.join(CRLF)}${CRLF}${CRLF}${mixedBody}${CRLF}`;
}
