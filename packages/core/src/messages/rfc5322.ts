const FILENAME_MAX_LENGTH = 80;
const DEFAULT_EML_STEM = "message";
const EML_EXTENSION = ".eml";
const ASCII_SPACE = 0x20;
const ASCII_TAB = 0x09;
const ASCII_CR = 0x0d;
const ASCII_LF = 0x0a;
const ASCII_DEL = 0x7f;

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

/** Collapse whitespace and strip control characters so a string is safe inside a single header. */
export function sanitizeHeaderValue(value: string): string {
  let out = "";
  let pendingSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === ASCII_CR || code === ASCII_LF || code === ASCII_TAB || code === ASCII_SPACE) {
      if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (code < ASCII_SPACE || code === ASCII_DEL) continue;
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += value[i]!;
  }
  return out;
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
