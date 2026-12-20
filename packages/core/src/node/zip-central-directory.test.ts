import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { describe, expect, it } from "vitest";
import {
  bufferZipReader,
  parseZipCentralDirectory,
  ZipFormatError,
} from "./zip-central-directory.js";

function buildArchive(
  files: Array<[name: string, content: string | Uint8Array, stored?: boolean]>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  for (const [name, content, stored] of files) {
    const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
    const entry = stored ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    entry.push(data, true);
  }
  zip.end();
  return Buffer.concat(chunks);
}

/** Builds a minimal stored-entry archive with optional ZIP64 EOCD/locator. */
function buildStoredEntries(
  names: string[],
  options: { encrypted?: boolean; method?: number; zip64?: boolean } = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const encodedNames = names.map((name) => encoder.encode(name));
  const localSize = encodedNames.reduce((sum, name) => sum + 30 + name.length, 0);
  const cdSize = encodedNames.reduce((sum, name) => sum + 46 + name.length, 0);
  const flags = options.encrypted ? 1 : 0;
  const method = options.method ?? 0;
  const zip64Tail = options.zip64 ? 56 + 20 : 0;
  const bytes = new Uint8Array(localSize + cdSize + zip64Tail + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const offsets: number[] = [];
  for (const name of encodedNames) {
    offsets.push(at);
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, flags, true);
    view.setUint16(at + 8, method, true);
    view.setUint16(at + 26, name.length, true);
    bytes.set(name, at + 30);
    at += 30 + name.length;
  }
  const cdOffset = at;
  for (let index = 0; index < encodedNames.length; index++) {
    const name = encodedNames[index]!;
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, flags, true);
    view.setUint16(at + 10, method, true);
    view.setUint16(at + 28, name.length, true);
    view.setUint32(at + 42, offsets[index]!, true);
    bytes.set(name, at + 46);
    at += 46 + name.length;
  }
  if (options.zip64) {
    const zip64EocdOffset = at;
    view.setUint32(at, 0x06064b50, true);
    view.setBigUint64(at + 4, 44n, true);
    view.setUint16(at + 12, 45, true);
    view.setUint16(at + 14, 45, true);
    view.setBigUint64(at + 24, BigInt(names.length), true);
    view.setBigUint64(at + 32, BigInt(names.length), true);
    view.setBigUint64(at + 40, BigInt(cdSize), true);
    view.setBigUint64(at + 48, BigInt(cdOffset), true);
    at += 56;
    view.setUint32(at, 0x07064b50, true);
    view.setBigUint64(at + 8, BigInt(zip64EocdOffset), true);
    view.setUint32(at + 16, 1, true);
    at += 20;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, options.zip64 ? 0xffff : names.length, true);
  view.setUint16(at + 10, options.zip64 ? 0xffff : names.length, true);
  view.setUint32(at + 12, options.zip64 ? 0xffffffff : cdSize, true);
  view.setUint32(at + 16, options.zip64 ? 0xffffffff : cdOffset, true);
  return bytes;
}

describe("parseZipCentralDirectory", () => {
  it("lists entry names and uncompressed sizes without inflating payloads", async () => {
    const bytes = buildArchive([
      ["README.md", "hello world"],
      ["src/index.ts", "export const ok = true;\n", true],
    ]);
    const listing = await parseZipCentralDirectory(bufferZipReader(bytes), bytes.byteLength);
    expect(listing.truncated).toBe(false);
    expect(listing.totalEntries).toBe(2);
    expect(listing.entries.map((entry) => [entry.name, entry.uncompressedSize])).toEqual([
      ["README.md", 11],
      ["src/index.ts", 24],
    ]);
  });

  it("caps collected entries at collectLimit while reporting the total count", async () => {
    const bytes = buildStoredEntries(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
    const listing = await parseZipCentralDirectory(bufferZipReader(bytes), bytes.byteLength, {
      collectLimit: 3,
    });
    expect(listing.truncated).toBe(true);
    expect(listing.totalEntries).toBe(5);
    expect(listing.entries.map((entry) => entry.name)).toEqual(["a.txt", "b.txt", "c.txt"]);

    const exact = await parseZipCentralDirectory(bufferZipReader(bytes), bytes.byteLength, {
      collectLimit: 5,
    });
    expect(exact.truncated).toBe(false);
    expect(exact.totalEntries).toBe(5);
    expect(exact.entries).toHaveLength(5);
  });

  it("allows encrypted and non-deflate entries only when opted in", async () => {
    const encrypted = buildStoredEntries(["secret.txt"], { encrypted: true });
    await expect(
      parseZipCentralDirectory(bufferZipReader(encrypted), encrypted.byteLength),
    ).rejects.toBeInstanceOf(ZipFormatError);
    const listedEncrypted = await parseZipCentralDirectory(
      bufferZipReader(encrypted),
      encrypted.byteLength,
      { allowEncrypted: true },
    );
    expect(listedEncrypted.entries[0]).toMatchObject({ name: "secret.txt", encrypted: true });

    const bzip2 = buildStoredEntries(["data.bin"], { method: 12 });
    await expect(
      parseZipCentralDirectory(bufferZipReader(bzip2), bzip2.byteLength),
    ).rejects.toBeInstanceOf(ZipFormatError);
    const listedBzip2 = await parseZipCentralDirectory(bufferZipReader(bzip2), bzip2.byteLength, {
      allowUnsupportedMethod: true,
    });
    expect(listedBzip2.entries[0]).toMatchObject({ name: "data.bin", method: 12 });
  });

  it("refuses archives exceeding entry or central-directory budgets before reading records", async () => {
    const bytes = buildStoredEntries(["a.txt", "b.txt", "c.txt"], { zip64: true });
    let reads = 0;
    const base = bufferZipReader(bytes);
    const counted = async (position: number, buffer: Uint8Array) => {
      reads += 1;
      return base(position, buffer);
    };
    await expect(
      parseZipCentralDirectory(counted, bytes.byteLength, { maxDirectoryEntries: 2 }),
    ).rejects.toBeInstanceOf(ZipFormatError);
    expect(reads).toBe(3);

    await expect(
      parseZipCentralDirectory(bufferZipReader(bytes), bytes.byteLength, {
        maxCentralDirectoryBytes: 10,
      }),
    ).rejects.toBeInstanceOf(ZipFormatError);
  });

  it("rejects non-ZIP, truncated, and empty inputs", async () => {
    const valid = buildArchive([["a.txt", "hi"]]);
    for (const bad of [
      new Uint8Array(0),
      new TextEncoder().encode("not a zip file"),
      valid.subarray(0, Math.floor(valid.byteLength / 2)),
    ]) {
      await expect(
        parseZipCentralDirectory(bufferZipReader(bad), bad.byteLength),
      ).rejects.toBeInstanceOf(ZipFormatError);
    }
  });

  it("handles a ZIP with zero entries", async () => {
    const empty = buildArchive([]);
    const listing = await parseZipCentralDirectory(bufferZipReader(empty), empty.byteLength);
    expect(listing.totalEntries).toBe(0);
    expect(listing.truncated).toBe(false);
    expect(listing.entries).toEqual([]);
  });
});
