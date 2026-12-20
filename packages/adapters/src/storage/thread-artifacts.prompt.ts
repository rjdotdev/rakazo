import { sliceWellFormed } from "@rakazo/core";
import type { MaterializedThreadFile, ZipArchiveListingResult } from "./thread-artifacts.js";

const ZIP_LISTING_MAX_NAME_CHARS = 256;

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

function zipListingSection(listing: ZipArchiveListingResult): string {
  const archiveName = JSON.stringify(listing.name);
  if (listing.status === "unreadable") {
    return `Contents of ${archiveName} could not be listed (not a readable ZIP archive).`;
  }
  if (listing.status === "unavailable") {
    return `Contents of ${archiveName} could not be loaded.`;
  }
  if (listing.totalEntries === 0) {
    return `Contents of ${archiveName} (0 entries): empty archive.`;
  }
  const noun = listing.totalEntries === 1 ? "entry" : "entries";
  const header = `Contents of ${archiveName} (${listing.totalEntries} ${noun}; names and uncompressed sizes only, contents cannot be extracted without a computer):`;
  const lines = listing.entries.map((entry) => {
    const displayName =
      entry.name.length > ZIP_LISTING_MAX_NAME_CHARS
        ? `${sliceWellFormed(entry.name, ZIP_LISTING_MAX_NAME_CHARS)}…`
        : entry.name;
    const suffix = entry.encrypted ? ", encrypted" : "";
    return `- ${JSON.stringify(displayName)} (${entry.uncompressedSize} bytes${suffix})`;
  });
  const footer = listing.truncated
    ? [`…truncated: showing ${listing.entries.length} of ${listing.totalEntries} entries.`]
    : [];
  return [header, ...lines, ...footer].join("\n");
}

export function zipArchiveListingsInstruction(
  listings: readonly ZipArchiveListingResult[],
): string {
  if (!listings.length) return "";
  return listings.map(zipListingSection).join("\n\n");
}

/** Prompt text plus the subset containing archive entry names that taint the run. */
export function zipArchivePromptContext(listings: readonly ZipArchiveListingResult[]): {
  prompt: string;
  outsideText: string;
} {
  return {
    prompt: zipArchiveListingsInstruction(listings),
    outsideText: zipArchiveListingsInstruction(
      listings.filter((listing) => listing.status === "ok" && listing.entries.length > 0),
    ),
  };
}
