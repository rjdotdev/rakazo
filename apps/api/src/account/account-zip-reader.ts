import type { FileHandle } from "node:fs/promises";
import {
  decodeZipEntryName,
  parseZipCentralDirectory,
  readExact,
  readZip64ExtraValues,
  ZIP_READ_WINDOW_BYTES,
  ZipFormatError,
} from "@rakazo/core/node/zip-central-directory";
import { Inflate } from "fflate";

export { readExact, ZipFormatError };

/**
 * Random-access ZIP reading for account imports.
 *
 * The streaming reader this replaces could not tell where a data-descriptor
 * entry ends, so it scanned the raw upload for the next local-header
 * signature — and a zip stored inside the export leaks its inner headers
 * into the stream. This module instead reads the central directory from a
 * spooled file via the shared random-access parser, validates local headers
 * and data descriptors, and inflates entries incrementally in 16 KiB slices.
 *
 * fflate's own central-directory APIs (`unzipSync`/`unzip`) take the whole
 * archive as one buffer, and `unzipSync` reads the ZIP64 end-of-central-
 * directory count and offset as 32-bit values, so neither is usable for a
 * body that may be up to 4 GiB.
 */

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;

/** One entry, located by the central directory and its local header. */
export type ZipEntry = {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dataOffset: number;
  /** The data-descriptor flag (bit 3) is set: sizes live after the data. */
  dataDescriptor: boolean;
  /** The entry's sizes came from a ZIP64 extra field (wider descriptor). */
  zip64Sizes: boolean;
};

/** Bounds one read so a single slice never holds a whole entry. */
const READ_SLICE_BYTES = 16 * 1024;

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

const MAX_SAFE_U64 = BigInt(Number.MAX_SAFE_INTEGER);
const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);
const u64 = (view: DataView, offset: number): number => {
  const value = view.getBigUint64(offset, true);
  if (value > MAX_SAFE_U64) throw new ZipFormatError();
  return Number(value);
};

const EMPTY_BYTES = new Uint8Array(0);

/**
 * Reusable forward-sliding window over a FileHandle for sequential local-header validation.
 * Each read is a fixed-size structure or a field with a 16-bit length, so it fits in one window.
 * Callers must consume returned subarrays before the next read.
 */
class WindowedReader {
  private readonly window = new Uint8Array(ZIP_READ_WINDOW_BYTES);
  private start = 0;
  private length = 0;

  constructor(
    private readonly handle: FileHandle,
    private readonly fileSize: number,
  ) {}

  async slice(offset: number, size: number): Promise<Uint8Array> {
    if (offset < 0 || size < 0 || offset > this.fileSize - size) throw new ZipFormatError();
    if (size === 0) return EMPTY_BYTES;
    if (offset < this.start || offset + size > this.start + this.length) {
      const want = Math.min(this.window.byteLength, this.fileSize - offset);
      await readExact(this.handle, offset, this.window.subarray(0, want));
      this.start = offset;
      this.length = want;
    }
    return this.window.subarray(offset - this.start, offset - this.start + size);
  }
}

/**
 * Reads and validates the central directory, returning entries in
 * local-header order — the order the bytes actually appear in the file,
 * which is what "manifest first" means. The directory itself may list
 * them in any order.
 */
export async function parseZipArchive(handle: FileHandle): Promise<ZipEntry[]> {
  const { size: fileSize } = await handle.stat();
  const { directory, entries: rawEntries } = await parseZipCentralDirectory(
    (position, buffer) => readExact(handle, position, buffer),
    fileSize,
  );
  const entries: Array<ZipEntry & { extra: Uint8Array }> = rawEntries.map(
    ({ encrypted: _encrypted, ...entry }) => ({
      ...entry,
      dataOffset: -1,
      dataDescriptor: false,
    }),
  );
  entries.sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const reader = new WindowedReader(handle, fileSize);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (index > 0 && entry.localHeaderOffset <= entries[index - 1]!.localHeaderOffset)
      throw new ZipFormatError();
    await validateLocalHeader(reader, fileSize, entry, directory.offset);
    const nextOffset =
      index + 1 < entries.length ? entries[index + 1]!.localHeaderOffset : directory.offset;
    if (entry.dataOffset + entry.compressedSize > nextOffset) throw new ZipFormatError();
  }
  return entries.map(({ extra: _extra, ...entry }) => entry);
}

async function validateLocalHeader(
  reader: WindowedReader,
  fileSize: number,
  entry: ZipEntry & { extra: Uint8Array },
  directoryOffset: number,
): Promise<void> {
  const header = await reader.slice(entry.localHeaderOffset, 30);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (u32(view, 0) !== LOCAL_HEADER) throw new ZipFormatError();
  const flags = u16(view, 6);
  const method = u16(view, 8);
  if (flags !== entry.flags || method !== entry.method) throw new ZipFormatError();
  // Read all fixed-header fields before the next window slice can overwrite the buffer.
  const localCrc = u32(view, 14);
  let localCompressedSize = u32(view, 18);
  let localUncompressedSize = u32(view, 22);
  const nameLength = u16(view, 26);
  const extraLength = u16(view, 28);
  const nameBytes = await reader.slice(entry.localHeaderOffset + 30, nameLength);
  if (decodeZipEntryName(nameBytes, (flags & 0x800) !== 0) !== entry.name)
    throw new ZipFormatError();
  entry.dataOffset = entry.localHeaderOffset + 30 + nameLength + extraLength;
  if (entry.dataOffset > fileSize) throw new ZipFormatError();
  entry.dataDescriptor = (flags & 8) !== 0;
  if (!entry.dataDescriptor) {
    if (localCompressedSize === 0xffffffff || localUncompressedSize === 0xffffffff) {
      const extra = await reader.slice(entry.localHeaderOffset + 30 + nameLength, extraLength);
      const values = readZip64ExtraValues(
        extra,
        localUncompressedSize === 0xffffffff,
        localCompressedSize === 0xffffffff,
        false,
      );
      if (values.uncompressed !== undefined) localUncompressedSize = values.uncompressed;
      if (values.compressed !== undefined) localCompressedSize = values.compressed;
    }
    if (
      localCrc !== entry.crc ||
      localCompressedSize !== entry.compressedSize ||
      localUncompressedSize !== entry.uncompressedSize
    )
      throw new ZipFormatError();
  }
  if (entry.dataOffset + entry.compressedSize > fileSize) throw new ZipFormatError();
  if (entry.dataOffset + entry.compressedSize > directoryOffset) throw new ZipFormatError();
  if (entry.dataDescriptor) await validateDataDescriptor(reader, entry);
}

async function validateDataDescriptor(reader: WindowedReader, entry: ZipEntry): Promise<void> {
  // The descriptor is 12 bytes (CRC + sizes), or 16 with its signature;
  // ZIP64 entries carry 8-byte sizes instead of 4-byte ones.
  const wide = entry.zip64Sizes;
  const dataEnd = entry.dataOffset + entry.compressedSize;
  const probe = await reader.slice(dataEnd, wide ? 24 : 16);
  const view = new DataView(probe.buffer, probe.byteOffset, probe.byteLength);
  const signed = u32(view, 0) === DATA_DESCRIPTOR;
  const at = signed ? 4 : 0;
  const crc = u32(view, at);
  const compressedSize = wide ? u64(view, at + 4) : u32(view, at + 4);
  const uncompressedSize = wide ? u64(view, at + 12) : u32(view, at + 8);
  if (
    crc !== entry.crc ||
    compressedSize !== entry.compressedSize ||
    uncompressedSize !== entry.uncompressedSize
  )
    throw new ZipFormatError();
}

/**
 * Inflates one entry from the file, calling `onData` for each output
 * chunk. The entry's bytes are verified against its recorded CRC and its
 * recorded uncompressed size; a mismatch, a corrupt deflate stream, or a
 * truncated entry throws `ZipFormatError`. Throws from `onData` abort the
 * inflation at once. `onFlush`, when given, runs after each compressed-input
 * slice is pushed, so the caller can drain the output in bounded batches
 * instead of queueing a whole entry; a throw from it aborts the inflation
 * and reaches the caller unchanged.
 */
export async function inflateEntry(
  handle: FileHandle,
  entry: ZipEntry,
  onData: (chunk: Uint8Array, final: boolean) => void,
  onFlush?: () => Promise<void>,
): Promise<void> {
  let crc = 0;
  let emitted = 0;
  if (entry.method === 0) {
    let remaining = entry.compressedSize;
    let offset = entry.dataOffset;
    if (remaining === 0) {
      onData(new Uint8Array(0), true);
      await onFlush?.();
    } else {
      while (remaining > 0) {
        const want = Math.min(READ_SLICE_BYTES, remaining);
        const chunk = new Uint8Array(want);
        await readExact(handle, offset, chunk);
        crc = crc32(chunk, crc);
        emitted += want;
        remaining -= want;
        offset += want;
        onData(chunk, remaining === 0);
        await onFlush?.();
      }
    }
  } else {
    const inflate = new Inflate();
    let sawFinal = false;
    // A throw from onData (a limit breach) must reach the caller unchanged
    // and stop the inflation at once — it is not a corrupt deflate stream.
    let aborted: unknown = null;
    inflate.ondata = (data, final) => {
      if (aborted !== null) return;
      try {
        crc = crc32(data, crc);
        emitted += data.length;
        if (final) sawFinal = true;
        onData(data, final);
      } catch (error) {
        aborted = error;
        throw error;
      }
    };
    // A throw from onFlush must also reach the caller unchanged, not become
    // a format error; routing it through `aborted` keeps both paths alike.
    const flush = async () => {
      try {
        await onFlush?.();
      } catch (error) {
        aborted = error;
        throw error;
      }
    };
    let remaining = entry.compressedSize;
    let offset = entry.dataOffset;
    try {
      if (remaining === 0) {
        inflate.push(new Uint8Array(0), true);
        await flush();
      } else {
        while (remaining > 0) {
          const want = Math.min(READ_SLICE_BYTES, remaining);
          const chunk = new Uint8Array(want);
          await readExact(handle, offset, chunk);
          remaining -= want;
          offset += want;
          inflate.push(chunk, remaining === 0);
          await flush();
        }
      }
    } catch {
      if (aborted !== null) throw aborted;
      throw new ZipFormatError();
    }
    if (aborted !== null) throw aborted;
    if (!sawFinal) throw new ZipFormatError();
  }
  // The recorded size is attacker-controlled, but the emitted bytes are not:
  // an entry that inflates to a different size than recorded is corrupt,
  // even when its checksum and data descriptor agree with the record.
  if (emitted !== entry.uncompressedSize) throw new ZipFormatError();
  if (crc !== entry.crc) throw new ZipFormatError();
}
