import { sliceWellFormed } from "@rakazo/core";
import type { MaterializedThreadFile, ZipArchiveListingResult } from "./thread-artifacts.js";

const ZIP_LISTING_MAX_NAME_CHARS = 256;
/** Total prompt character budget across all listed ZIP archives in one turn. */
export const ZIP_LISTING_PROMPT_MAX_CHARS = 16_000;

function fileLine(file: MaterializedThreadFile): string {
  return `- ${JSON.stringify(file.name)} (${file.mimeType}, ${file.size} bytes): ${JSON.stringify(file.path)}`;
}

export function currentTurnFilesInstruction(files: readonly MaterializedThreadFile[]): string {
  if (!files.length) return "";
  return [
    "Attachments will be copied to these paths when a tool needs the computer. If an image is visible directly in your input, answer from that image without starting the computer. Inspect files not visible in your input with file tools before answering questions about their contents:",
    ...files.map(fileLine),
  ].join("\n");
}

export function recentThreadFilesInstruction(files: readonly MaterializedThreadFile[]): string {
  if (!files.length) return "";
  return [
    "Files attached earlier in this conversation are also on your computer:",
    ...files.map(fileLine),
  ].join("\n");
}

function quoteZipName(name: string, maxChars = ZIP_LISTING_MAX_NAME_CHARS): string {
  const quoted = JSON.stringify(name);
  if (quoted.length <= maxChars) return quoted;
  let low = 0;
  let high = Math.min(name.length, maxChars);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (JSON.stringify(`${sliceWellFormed(name, mid)}…`).length <= maxChars) low = mid;
    else high = mid - 1;
  }
  return JSON.stringify(`${sliceWellFormed(name, low)}…`);
}

type PreparedZipSection =
  | { kind: "status"; text: string }
  | {
      kind: "entries";
      header: string;
      lines: string[];
      totalEntries: number;
      truncated: boolean;
    };

function zipTruncationFooter(shown: number, total: number): string {
  return `…truncated: showing ${shown} of ${total} entries.`;
}

function prepareZipSection(listing: ZipArchiveListingResult): PreparedZipSection {
  const archiveName = quoteZipName(listing.name);
  if (listing.status === "unreadable") {
    return {
      kind: "status",
      text: `Contents of ${archiveName} could not be listed (not a readable ZIP archive).`,
    };
  }
  if (listing.status === "unavailable") {
    return {
      kind: "status",
      text: `Contents of ${archiveName} could not be loaded.`,
    };
  }
  if (listing.totalEntries === 0) {
    return {
      kind: "status",
      text: `Contents of ${archiveName} (0 entries): empty archive.`,
    };
  }
  const noun = listing.totalEntries === 1 ? "entry" : "entries";
  return {
    kind: "entries",
    header: `Contents of ${archiveName} (${listing.totalEntries} ${noun}; names and uncompressed sizes only, contents cannot be extracted without a computer):`,
    lines: listing.entries.map((entry) => {
      const suffix = entry.encrypted ? ", encrypted" : "";
      return `- ${quoteZipName(entry.name)} (${entry.uncompressedSize} bytes${suffix})`;
    }),
    totalEntries: listing.totalEntries,
    truncated: listing.truncated,
  };
}

function sectionFullLength(section: PreparedZipSection): number {
  if (section.kind === "status") return section.text.length;
  let length = section.header.length;
  for (const line of section.lines) length += 1 + line.length;
  if (section.truncated)
    length += 1 + zipTruncationFooter(section.lines.length, section.totalEntries).length;
  return length;
}

function fitZipEntriesSection(
  section: Extract<PreparedZipSection, { kind: "entries" }>,
  budget: number,
): { text: string; hasEntries: boolean } | undefined {
  const fullFooter = section.truncated
    ? [zipTruncationFooter(section.lines.length, section.totalEntries)]
    : [];
  const full = [section.header, ...section.lines, ...fullFooter].join("\n");
  if (full.length <= budget) {
    return { text: full, hasEntries: section.lines.length > 0 };
  }
  const kept: string[] = [];
  let used = section.header.length;
  for (let i = 0; i < section.lines.length; i++) {
    const line = section.lines[i]!;
    const footerLen = 1 + zipTruncationFooter(i + 1, section.totalEntries).length;
    if (used + 1 + line.length + footerLen > budget) break;
    kept.push(line);
    used += 1 + line.length;
  }
  const text = [
    section.header,
    ...kept,
    zipTruncationFooter(kept.length, section.totalEntries),
  ].join("\n");
  return text.length <= budget ? { text, hasEntries: kept.length > 0 } : undefined;
}

/** Prompt text bounded to a shared character budget, plus the exact rendered entry sections that taint the run. */
export function zipArchivePromptContext(
  listings: readonly ZipArchiveListingResult[],
  maxChars = ZIP_LISTING_PROMPT_MAX_CHARS,
): {
  prompt: string;
  outsideText: string;
} {
  if (!listings.length) return { prompt: "", outsideText: "" };
  const prepared = listings.map(prepareZipSection);
  const fullLengths = prepared.map(sectionFullLength);
  const separatorTotal = 2 * (prepared.length - 1);
  const totalFull = fullLengths.reduce((sum, length) => sum + length, 0) + separatorTotal;

  let budgets: number[];
  if (totalFull <= maxChars) {
    budgets = fullLengths;
  } else {
    budgets = new Array<number>(prepared.length).fill(0);
    const indices = prepared
      .map((_, index) => index)
      .sort((a, b) => fullLengths[a]! - fullLengths[b]!);
    let left = Math.max(0, maxChars - separatorTotal);
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i]!;
      const share = Math.floor(left / (indices.length - i));
      const allocated = Math.min(fullLengths[idx]!, share);
      budgets[idx] = allocated;
      left -= allocated;
    }
  }

  const rendered: Array<{ text: string; hasEntries: boolean }> = [];
  let used = 0;
  let omitted = 0;
  for (let i = 0; i < prepared.length; i++) {
    const section = prepared[i]!;
    const sep = rendered.length > 0 ? 2 : 0;
    const available = Math.min(budgets[i]!, maxChars - used - sep);
    const fitted =
      section.kind === "status"
        ? section.text.length <= available
          ? { text: section.text, hasEntries: false }
          : undefined
        : fitZipEntriesSection(section, available);
    if (!fitted) {
      omitted += 1;
      continue;
    }
    rendered.push(fitted);
    used += sep + fitted.text.length;
  }

  if (omitted > 0) {
    let notice = `…truncated: ${omitted} of ${prepared.length} archives omitted.`;
    while (rendered.length > 0 && used + 2 + notice.length > maxChars) {
      const removed = rendered.pop()!;
      used -= removed.text.length + (rendered.length > 0 ? 2 : 0);
      omitted += 1;
      notice = `…truncated: ${omitted} of ${prepared.length} archives omitted.`;
    }
    const finalSep = rendered.length > 0 ? 2 : 0;
    if (used + finalSep + notice.length <= maxChars) {
      rendered.push({ text: notice, hasEntries: false });
    }
  }

  return {
    prompt: rendered.map((section) => section.text).join("\n\n"),
    outsideText: rendered
      .filter((section) => section.hasEntries)
      .map((section) => section.text)
      .join("\n\n"),
  };
}

export function zipArchiveListingsInstruction(
  listings: readonly ZipArchiveListingResult[],
  maxChars = ZIP_LISTING_PROMPT_MAX_CHARS,
): string {
  return zipArchivePromptContext(listings, maxChars).prompt;
}
