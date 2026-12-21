import type { FileHandle } from "node:fs/promises";

export const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
export const ZIP64_END_OF_CENTRAL_DIRECTORY = 0x06064b50;
export const ZIP64_END_OF_CENTRAL_DIRECTORY_LOCATOR = 0x07064b50;
const CENTRAL_HEADER = 0x02014b50;
const ZIP64_EXTRA_TAG = 0x0001;
const UNICODE_PATH_EXTRA_TAG = 0x7075;

// Bounds central-directory metadata allocation before accumulating entries.
export const MAX_ARCHIVE_ENTRIES = 100_000;
export const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;
export const ZIP_READ_WINDOW_BYTES = 64 * 1024;

const MAX_SAFE_U64 = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_EOCD_COMMENT_BYTES = 65_535;
const EOCD_BYTES = 22;
const ZIP64_LOCATOR_BYTES = 20;
const ZIP64_EOCD_BYTES = 56;
const CENTRAL_HEADER_FIXED_BYTES = 46;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

const utf8Decoder = new TextDecoder("utf-8");
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const legacyDecoder = new TextDecoder("windows-1252");
// CP437 bytes 0x80..0xFF (0x00..0x7F match ASCII).
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < 256; value++) {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    table[value] = crc >>> 0;
  }
  return table;
})();

/** Standard CRC-32 (IEEE); pass a previous result to continue a stream. */
export function crc32(data: Uint8Array, previous = 0): number {
  let crc = ~previous;
  for (let index = 0; index < data.length; index++) {
    const byte = data[index]!;
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

/** An archive header or central-directory entry could not be parsed or violated bounds. */
export class ZipFormatError extends Error {
  constructor(message = "The file is not a readable ZIP archive.") {
    super(message);
    this.name = "ZipFormatError";
  }
}

type ZipReadExact = (position: number, buffer: Uint8Array) => Promise<void>;

type ZipCentralDirectoryInfo = {
  entries: number;
  size: number;
  offset: number;
};

type ZipCentralDirectoryEntry = {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  /** The entry's sizes came from a ZIP64 extra field (wider descriptor). */
  zip64Sizes: boolean;
  /** General purpose bit 0: entry payload is encrypted. */
  encrypted: boolean;
};

type ZipCentralDirectoryListing = {
  directory: ZipCentralDirectoryInfo;
  entries: ZipCentralDirectoryEntry[];
  /** Total entry count declared in the central directory. */
  totalEntries: number;
  truncated: boolean;
};

type ParseZipCentralDirectoryOptions = {
  /** Refuse archives declaring more than this many entries before reading records. */
  maxDirectoryEntries?: number;
  /** Refuse archives whose central directory exceeds this byte budget. */
  maxCentralDirectoryBytes?: number;
  /** Stop collecting after this many entries while still returning the declared total. */
  collectLimit?: number;
  allowEncrypted?: boolean;
  allowUnsupportedMethod?: boolean;
  /**
   * Resolve legacy filenames using validated Info-ZIP Unicode Path metadata (0x7075),
   * unflagged valid UTF-8, then CP437. Leave false for strict import header matching.
   */
  preferUnicodeNames?: boolean;
  signal?: AbortSignal;
};

const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);
const u64 = (view: DataView, offset: number): number => {
  const value = view.getBigUint64(offset, true);
  if (value > MAX_SAFE_U64) throw new ZipFormatError();
  return Number(value);
};

/** Reads exactly `buffer.length` bytes from `position` in `handle`, or throws `ZipFormatError`. */
export async function readExact(
  handle: FileHandle,
  position: number,
  buffer: Uint8Array,
): Promise<void> {
  if (position < 0 || !Number.isSafeInteger(position)) throw new ZipFormatError();
  let read = 0;
  while (read < buffer.byteLength) {
    const { bytesRead } = await handle.read(
      buffer,
      read,
      buffer.byteLength - read,
      position + read,
    );
    if (bytesRead === 0) throw new ZipFormatError();
    read += bytesRead;
  }
}

export function decodeZipEntryName(bytes: Uint8Array, utf8: boolean): string {
  return (utf8 ? utf8Decoder : legacyDecoder).decode(bytes);
}

function decodeCp437(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]!;
  }
  return out;
}

function readUnicodePathExtra(extra: Uint8Array, rawName: Uint8Array): string | undefined {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let at = 0;
  while (at + 4 <= extra.byteLength) {
    const tag = u16(view, at);
    const size = u16(view, at + 2);
    if (at + 4 + size > extra.byteLength) return undefined;
    if (tag === UNICODE_PATH_EXTRA_TAG) {
      if (size < 5 || view.getUint8(at + 4) !== 1) return undefined;
      if (u32(view, at + 5) !== crc32(rawName)) return undefined;
      try {
        return utf8FatalDecoder.decode(extra.subarray(at + 9, at + 4 + size));
      } catch {
        return undefined;
      }
    }
    at += 4 + size;
  }
  return undefined;
}

function decodeListingZipEntryName(rawName: Uint8Array, extra: Uint8Array, utf8: boolean): string {
  if (utf8) return utf8Decoder.decode(rawName);
  const unicodePath = readUnicodePathExtra(extra, rawName);
  if (unicodePath !== undefined) return unicodePath;
  try {
    return utf8FatalDecoder.decode(rawName);
  } catch {
    return decodeCp437(rawName);
  }
}

/**
 * Reads ZIP64 values out of an extra field. Only the fields whose 32-bit value
 * is 0xFFFFFFFF are present, in the order uncompressed size, compressed size,
 * local-header offset.
 */
export function readZip64ExtraValues(
  extra: Uint8Array,
  wantUncompressed: boolean,
  wantCompressed: boolean,
  wantOffset: boolean,
): { uncompressed?: number; compressed?: number; offset?: number } {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let at = 0;
  while (at + 4 <= extra.byteLength) {
    const tag = u16(view, at);
    const size = u16(view, at + 2);
    if (tag === ZIP64_EXTRA_TAG) {
      if (at + 4 + size > extra.byteLength) throw new ZipFormatError();
      let cursor = at + 4;
      const take = () => {
        if (cursor + 8 > at + 4 + size || cursor + 8 > extra.byteLength) {
          throw new ZipFormatError();
        }
        const value = u64(view, cursor);
        cursor += 8;
        return value;
      };
      return {
        ...(wantUncompressed ? { uncompressed: take() } : {}),
        ...(wantCompressed ? { compressed: take() } : {}),
        ...(wantOffset ? { offset: take() } : {}),
      };
    }
    at += 4 + size;
  }
  throw new ZipFormatError();
}

async function readZipCentralDirectory(
  readAt: ZipReadExact,
  fileSize: number,
  maxDirectoryEntries: number,
  maxCentralDirectoryBytes: number,
): Promise<ZipCentralDirectoryInfo> {
  if (!Number.isSafeInteger(fileSize) || fileSize < EOCD_BYTES) throw new ZipFormatError();
  const tailSize = Math.min(
    fileSize,
    MAX_EOCD_COMMENT_BYTES + EOCD_BYTES + ZIP64_LOCATOR_BYTES + ZIP64_EOCD_BYTES,
  );
  const tail = new Uint8Array(tailSize);
  await readAt(fileSize - tailSize, tail);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let at = tailSize - EOCD_BYTES; at >= 0; at--) {
    if (u32(view, at) !== END_OF_CENTRAL_DIRECTORY) continue;
    if (at + EOCD_BYTES + u16(view, at + 20) === tailSize) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new ZipFormatError();
  const endOffset = fileSize - tailSize + end;
  const disk = u16(view, end + 4);
  const directoryDisk = u16(view, end + 6);
  let entries = u16(view, end + 10);
  let size = u32(view, end + 12);
  let offset = u32(view, end + 16);
  const zip64 =
    entries === MAX_U16 || u16(view, end + 8) === MAX_U16 || size === MAX_U32 || offset === MAX_U32;
  if (disk !== 0 || directoryDisk !== 0) throw new ZipFormatError();
  if (zip64) {
    if (endOffset < ZIP64_LOCATOR_BYTES) throw new ZipFormatError();
    const locator = new Uint8Array(ZIP64_LOCATOR_BYTES);
    await readAt(endOffset - ZIP64_LOCATOR_BYTES, locator);
    const locatorView = new DataView(locator.buffer, locator.byteOffset, locator.byteLength);
    if (u32(locatorView, 0) !== ZIP64_END_OF_CENTRAL_DIRECTORY_LOCATOR) throw new ZipFormatError();
    const recordOffset = u64(locatorView, 8);
    if (recordOffset > fileSize - ZIP64_EOCD_BYTES) throw new ZipFormatError();
    const record = new Uint8Array(ZIP64_EOCD_BYTES);
    await readAt(recordOffset, record);
    const recordView = new DataView(record.buffer, record.byteOffset, record.byteLength);
    if (u32(recordView, 0) !== ZIP64_END_OF_CENTRAL_DIRECTORY) throw new ZipFormatError();
    entries = u64(recordView, 32);
    size = u64(recordView, 40);
    offset = u64(recordView, 48);
  }
  if (entries > maxDirectoryEntries || size > maxCentralDirectoryBytes) {
    throw new ZipFormatError();
  }
  if (offset > fileSize - size) throw new ZipFormatError();
  return { entries, size, offset };
}

function parseCentralRecord(
  view: DataView,
  at: number,
  options: {
    allowEncrypted: boolean;
    allowUnsupportedMethod: boolean;
    preferUnicodeNames: boolean;
  },
): { entry: ZipCentralDirectoryEntry; length: number } {
  if (u32(view, at) !== CENTRAL_HEADER) throw new ZipFormatError();
  const flags = u16(view, at + 8);
  const method = u16(view, at + 10);
  const crc = u32(view, at + 16);
  let compressedSize = u32(view, at + 20);
  let uncompressedSize = u32(view, at + 24);
  const nameLength = u16(view, at + 28);
  const extraLength = u16(view, at + 30);
  const commentLength = u16(view, at + 32);
  const disk = u16(view, at + 34);
  let localHeaderOffset = u32(view, at + 42);
  const length = CENTRAL_HEADER_FIXED_BYTES + nameLength + extraLength + commentLength;
  const bytes = new Uint8Array(view.buffer, view.byteOffset + at, length);
  const rawName = bytes.subarray(
    CENTRAL_HEADER_FIXED_BYTES,
    CENTRAL_HEADER_FIXED_BYTES + nameLength,
  );
  const extra = bytes.subarray(
    CENTRAL_HEADER_FIXED_BYTES + nameLength,
    CENTRAL_HEADER_FIXED_BYTES + nameLength + extraLength,
  );
  const utf8 = (flags & 0x800) !== 0;
  const name = options.preferUnicodeNames
    ? decodeListingZipEntryName(rawName, extra, utf8)
    : decodeZipEntryName(rawName, utf8);
  const zip64Sizes = compressedSize === MAX_U32 || uncompressedSize === MAX_U32;
  if (zip64Sizes || localHeaderOffset === MAX_U32) {
    const values = readZip64ExtraValues(
      extra,
      uncompressedSize === MAX_U32,
      compressedSize === MAX_U32,
      localHeaderOffset === MAX_U32,
    );
    if (values.uncompressed !== undefined) uncompressedSize = values.uncompressed;
    if (values.compressed !== undefined) compressedSize = values.compressed;
    if (values.offset !== undefined) localHeaderOffset = values.offset;
  }
  const encrypted = (flags & 1) !== 0;
  if (disk !== 0) throw new ZipFormatError();
  if (!options.allowEncrypted && encrypted) throw new ZipFormatError();
  if (!options.allowUnsupportedMethod && method !== 0 && method !== 8) throw new ZipFormatError();
  return {
    entry: {
      name,
      method,
      flags,
      crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      zip64Sizes,
      encrypted,
    },
    length,
  };
}

/**
 * Reads and validates the ZIP/ZIP64 central directory via random access without
 * inflating any entry payload. Enforces `maxDirectoryEntries` and
 * `maxCentralDirectoryBytes` before accumulating records.
 */
export async function parseZipCentralDirectory(
  readAt: ZipReadExact,
  fileSize: number,
  options: ParseZipCentralDirectoryOptions = {},
): Promise<ZipCentralDirectoryListing> {
  const maxDirectoryEntries = options.maxDirectoryEntries ?? MAX_ARCHIVE_ENTRIES;
  const maxCentralDirectoryBytes = options.maxCentralDirectoryBytes ?? MAX_CENTRAL_DIRECTORY_BYTES;
  const collectLimit = options.collectLimit;
  const recordOptions = {
    allowEncrypted: options.allowEncrypted ?? false,
    allowUnsupportedMethod: options.allowUnsupportedMethod ?? false,
    preferUnicodeNames: options.preferUnicodeNames ?? false,
  };

  options.signal?.throwIfAborted();
  const directory = await readZipCentralDirectory(
    readAt,
    fileSize,
    maxDirectoryEntries,
    maxCentralDirectoryBytes,
  );
  if (collectLimit !== undefined && collectLimit <= 0) {
    return {
      directory,
      entries: [],
      totalEntries: directory.entries,
      truncated: directory.entries > 0,
    };
  }

  const entries: ZipCentralDirectoryEntry[] = [];
  let position = directory.offset;
  const end = directory.offset + directory.size;
  let pending = new Uint8Array(0);
  let truncated = false;

  while (position < end || pending.length > 0) {
    options.signal?.throwIfAborted();
    if (position < end) {
      const want = Math.min(ZIP_READ_WINDOW_BYTES, end - position);
      const chunk = new Uint8Array(want);
      await readAt(position, chunk);
      position += want;
      const joined = new Uint8Array(pending.length + chunk.length);
      joined.set(pending);
      joined.set(chunk, pending.length);
      pending = joined;
    }
    const view = new DataView(pending.buffer, pending.byteOffset, pending.byteLength);
    let consumed = 0;
    while (consumed + CENTRAL_HEADER_FIXED_BYTES <= pending.length) {
      if (u32(view, consumed) !== CENTRAL_HEADER) throw new ZipFormatError();
      const nameLength = u16(view, consumed + 28);
      const extraLength = u16(view, consumed + 30);
      const commentLength = u16(view, consumed + 32);
      const length = CENTRAL_HEADER_FIXED_BYTES + nameLength + extraLength + commentLength;
      if (consumed + length > pending.length) break;
      const parsed = parseCentralRecord(view, consumed, recordOptions);
      if (parsed.length !== length) throw new ZipFormatError();
      if (entries.length >= directory.entries) throw new ZipFormatError();
      entries.push(parsed.entry);
      consumed += length;
      if (
        collectLimit !== undefined &&
        entries.length >= collectLimit &&
        directory.entries > collectLimit
      ) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
    pending = pending.subarray(consumed);
    if (position >= end && pending.length > 0) throw new ZipFormatError();
  }

  if (!truncated && entries.length !== directory.entries) throw new ZipFormatError();
  return {
    directory,
    entries,
    totalEntries: directory.entries,
    truncated,
  };
}
