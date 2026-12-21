const encoder = new TextEncoder();

type StoredZipFixtureEntry = {
  name: string | Uint8Array;
  content?: string | Uint8Array;
  encrypted?: boolean;
  flags?: number;
  method?: number;
  extra?: Uint8Array;
};

type BuildStoredZipOptions = {
  encrypted?: boolean;
  method?: number;
  flags?: number;
  extra?: Uint8Array;
  zip64?: boolean;
};

/** Builds a minimal stored-entry ZIP archive (optionally with ZIP64 EOCD/locator) for tests. */
export function buildStoredZip(
  entries: readonly (string | Uint8Array | StoredZipFixtureEntry)[],
  options: BuildStoredZipOptions = {},
): Uint8Array {
  const normalized = entries.map((entry) => {
    const item = typeof entry === "string" || entry instanceof Uint8Array ? { name: entry } : entry;
    const name = typeof item.name === "string" ? encoder.encode(item.name) : item.name;
    const data =
      item.content === undefined
        ? new Uint8Array(0)
        : typeof item.content === "string"
          ? encoder.encode(item.content)
          : item.content;
    const extra = item.extra ?? options.extra ?? new Uint8Array(0);
    const encrypted = item.encrypted ?? options.encrypted;
    const flags = item.flags ?? options.flags ?? (encrypted ? 1 : 0);
    const method = item.method ?? options.method ?? 0;
    return { name, data, extra, flags, method };
  });
  const localSize = normalized.reduce((sum, e) => sum + 30 + e.name.length + e.data.length, 0);
  const cdSize = normalized.reduce((sum, e) => sum + 46 + e.name.length + e.extra.length, 0);
  const zip64Tail = options.zip64 ? 56 + 20 : 0;
  const bytes = new Uint8Array(localSize + cdSize + zip64Tail + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const offsets: number[] = [];
  for (const entry of normalized) {
    offsets.push(at);
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, entry.flags, true);
    view.setUint16(at + 8, entry.method, true);
    view.setUint32(at + 18, entry.data.length, true);
    view.setUint32(at + 22, entry.data.length, true);
    view.setUint16(at + 26, entry.name.length, true);
    bytes.set(entry.name, at + 30);
    bytes.set(entry.data, at + 30 + entry.name.length);
    at += 30 + entry.name.length + entry.data.length;
  }
  const cdOffset = at;
  for (let index = 0; index < normalized.length; index++) {
    const entry = normalized[index]!;
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, entry.flags, true);
    view.setUint16(at + 10, entry.method, true);
    view.setUint32(at + 20, entry.data.length, true);
    view.setUint32(at + 24, entry.data.length, true);
    view.setUint16(at + 28, entry.name.length, true);
    view.setUint16(at + 30, entry.extra.length, true);
    view.setUint32(at + 42, offsets[index]!, true);
    bytes.set(entry.name, at + 46);
    bytes.set(entry.extra, at + 46 + entry.name.length);
    at += 46 + entry.name.length + entry.extra.length;
  }
  if (options.zip64) {
    const zip64EocdOffset = at;
    view.setUint32(at, 0x06064b50, true);
    view.setBigUint64(at + 4, 44n, true);
    view.setUint16(at + 12, 45, true);
    view.setUint16(at + 14, 45, true);
    view.setBigUint64(at + 24, BigInt(normalized.length), true);
    view.setBigUint64(at + 32, BigInt(normalized.length), true);
    view.setBigUint64(at + 40, BigInt(cdSize), true);
    view.setBigUint64(at + 48, BigInt(cdOffset), true);
    at += 56;
    view.setUint32(at, 0x07064b50, true);
    view.setBigUint64(at + 8, BigInt(zip64EocdOffset), true);
    view.setUint32(at + 16, 1, true);
    at += 20;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, options.zip64 ? 0xffff : normalized.length, true);
  view.setUint16(at + 10, options.zip64 ? 0xffff : normalized.length, true);
  view.setUint32(at + 12, options.zip64 ? 0xffffffff : cdSize, true);
  view.setUint32(at + 16, options.zip64 ? 0xffffffff : cdOffset, true);
  return bytes;
}

export async function* streamOf(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}
