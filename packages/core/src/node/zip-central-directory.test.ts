import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { describe, expect, it } from "vitest";
import {
  crc32,
  decodeZipEntryName,
  parseZipCentralDirectory,
  ZipFormatError,
} from "./zip-central-directory.js";
import { buildStoredZip } from "./zip-central-directory.test-support.js";

function bufferZipReader(bytes: Uint8Array) {
  return async (position: number, buffer: Uint8Array) => {
    if (
      position < 0 ||
      !Number.isSafeInteger(position) ||
      position > bytes.byteLength - buffer.byteLength
    ) {
      throw new ZipFormatError();
    }
    buffer.set(bytes.subarray(position, position + buffer.byteLength));
  };
}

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

function buildUnicodePathExtra(
  unicodeName: string,
  rawName: Uint8Array,
  options?: { version?: number; nameCrc?: number },
): Uint8Array {
  const utf8 = new TextEncoder().encode(unicodeName);
  const extra = new Uint8Array(4 + 5 + utf8.length);
  const view = new DataView(extra.buffer);
  view.setUint16(0, 0x7075, true);
  view.setUint16(2, 5 + utf8.length, true);
  view.setUint8(4, options?.version ?? 1);
  view.setUint32(5, options?.nameCrc ?? crc32(rawName), true);
  extra.set(utf8, 9);
  return extra;
}

describe("parseZipCentralDirectory", () => {
  it("lists entry names and uncompressed sizes without inflating payloads or copying extra fields", async () => {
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
    expect(listing.entries[0]).not.toHaveProperty("extra");
  });

  it("decodes CP437, unflagged UTF-8, and validated Info-ZIP Unicode path metadata only when opted in", async () => {
    // CP437 "café.txt" (0x82 = é)
    const cp437Bytes = new Uint8Array([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]);
    const cp437Zip = buildStoredZip([cp437Bytes], { flags: 0 });
    expect(decodeZipEntryName(cp437Bytes, false)).toBe("caf‚.txt");
    const strictListing = await parseZipCentralDirectory(
      bufferZipReader(cp437Zip),
      cp437Zip.byteLength,
    );
    expect(strictListing.entries[0]?.name).toBe("caf‚.txt");
    const unicodeListing = await parseZipCentralDirectory(
      bufferZipReader(cp437Zip),
      cp437Zip.byteLength,
      { preferUnicodeNames: true },
    );
    expect(unicodeListing.entries[0]?.name).toBe("café.txt");

    // Unflagged UTF-8 "café.txt"
    const utf8Bytes = new TextEncoder().encode("café.txt");
    const unflaggedUtf8Zip = buildStoredZip([utf8Bytes], { flags: 0 });
    const unflaggedResult = await parseZipCentralDirectory(
      bufferZipReader(unflaggedUtf8Zip),
      unflaggedUtf8Zip.byteLength,
      { preferUnicodeNames: true },
    );
    expect(unflaggedResult.entries[0]?.name).toBe("café.txt");

    // Valid Info-ZIP Unicode Path Extra Field (0x7075) overrides raw legacy name.
    const asciiFallback = new TextEncoder().encode("doc_?.txt");
    const validExtraZip = buildStoredZip([asciiFallback], {
      flags: 0,
      extra: buildUnicodePathExtra("日本語.txt", asciiFallback),
    });
    const extraResult = await parseZipCentralDirectory(
      bufferZipReader(validExtraZip),
      validExtraZip.byteLength,
      { preferUnicodeNames: true },
    );
    expect(extraResult.entries[0]?.name).toBe("日本語.txt");

    // Mismatched CRC or version causes 0x7075 to be ignored.
    const badCrcZip = buildStoredZip([asciiFallback], {
      flags: 0,
      extra: buildUnicodePathExtra("evil.txt", asciiFallback, { nameCrc: 0xdeadbeef }),
    });
    expect(
      (
        await parseZipCentralDirectory(bufferZipReader(badCrcZip), badCrcZip.byteLength, {
          preferUnicodeNames: true,
        })
      ).entries[0]?.name,
    ).toBe("doc_?.txt");

    const badVersionZip = buildStoredZip([asciiFallback], {
      flags: 0,
      extra: buildUnicodePathExtra("evil.txt", asciiFallback, { version: 2 }),
    });
    expect(
      (
        await parseZipCentralDirectory(bufferZipReader(badVersionZip), badVersionZip.byteLength, {
          preferUnicodeNames: true,
        })
      ).entries[0]?.name,
    ).toBe("doc_?.txt");
  });

  it("caps collected entries at collectLimit while reporting the total count", async () => {
    const bytes = buildStoredZip(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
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
    const encrypted = buildStoredZip(["secret.txt"], { encrypted: true });
    await expect(
      parseZipCentralDirectory(bufferZipReader(encrypted), encrypted.byteLength),
    ).rejects.toBeInstanceOf(ZipFormatError);
    const listedEncrypted = await parseZipCentralDirectory(
      bufferZipReader(encrypted),
      encrypted.byteLength,
      { allowEncrypted: true },
    );
    expect(listedEncrypted.entries[0]).toMatchObject({ name: "secret.txt", encrypted: true });

    const bzip2 = buildStoredZip(["data.bin"], { method: 12 });
    await expect(
      parseZipCentralDirectory(bufferZipReader(bzip2), bzip2.byteLength),
    ).rejects.toBeInstanceOf(ZipFormatError);
    const listedBzip2 = await parseZipCentralDirectory(bufferZipReader(bzip2), bzip2.byteLength, {
      allowUnsupportedMethod: true,
    });
    expect(listedBzip2.entries[0]).toMatchObject({ name: "data.bin", method: 12 });
  });

  it("refuses archives exceeding entry or central-directory budgets before reading records", async () => {
    const bytes = buildStoredZip(["a.txt", "b.txt", "c.txt"], { zip64: true });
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
