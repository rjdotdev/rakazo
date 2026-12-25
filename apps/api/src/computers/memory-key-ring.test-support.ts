import { randomBytes } from "node:crypto";
import type { SpaceKeyRecord, SpaceKeyStore } from "@rakazo/db";
import { ContentKeyRing, LocalKeyProvider } from "@rakazo/db";

/** Keys for encrypted homes, kept in memory. */
export function memoryKeyRing() {
  const keys: SpaceKeyRecord[] = [];
  const store: SpaceKeyStore = {
    forSpace: async (spaceId) => keys.filter((row) => row.spaceId === spaceId),
    byId: async (keyId) => keys.find((row) => row.id === keyId),
    insert: async (record) => {
      keys.push(record);
      return record;
    },
    rowContext: async () => undefined,
    sampleByMasterKey: async () => [],
  };
  return new ContentKeyRing(new LocalKeyProvider([{ id: "k1", key: randomBytes(32) }]), store);
}
