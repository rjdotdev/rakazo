import type { PrismaClient } from "../database/client.js";
import type { ContentLocation } from "./content-crypto.js";
import { ciphertextKeyId, decryptText, encryptText } from "./content-crypto.js";
import { contentEncryptionOf } from "./content-encryption.js";

/** Text for a column that the encrypting client does not cover, sealed when the Space seals its content. */
export async function sealSpaceText(
  prisma: PrismaClient,
  spaceId: string,
  location: ContentLocation,
  text: string,
): Promise<string> {
  const ring = contentEncryptionOf(prisma)?.ring;
  return ring?.encryptWrites ? encryptText(await ring.current(spaceId), location, text) : text;
}

export async function openSpaceText(
  prisma: PrismaClient,
  spaceId: string,
  location: ContentLocation,
  stored: string,
): Promise<string> {
  const keyId = ciphertextKeyId(stored);
  if (!keyId) return stored;
  const encryption = contentEncryptionOf(prisma);
  if (!encryption) throw new Error("Content encryption is unavailable");
  const key = await encryption.ring.byId(keyId);
  if (key.spaceId !== spaceId) throw new Error("Encrypted content belongs to another Space");
  return decryptText(key, location, stored);
}
