import { t } from "@lingui/core/macro";
import { TRUSTED_CA_FILE_MAX_BYTES, trustedCaFileText } from "@rakazo/core";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { accountRpcQuery } from "../query/query";

/** The CA certificates the account's own cloud computers and connectors trust. */
export function trustedCaCertificatesRead() {
  return accountRpcQuery("trustedCaCertificates/list");
}

/** Lets the person pick one certificate file; null when they cancel. */
export async function pickTrustedCaCertificate(): Promise<string | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: [
      "application/x-x509-ca-cert",
      "application/x-pem-file",
      "application/pkix-cert",
      "application/octet-stream",
      "text/plain",
    ],
    copyToCacheDirectory: true,
  });
  const asset = picked.canceled ? undefined : picked.assets?.[0];
  if (!asset) return null;
  const file = new File(asset.uri);
  try {
    if (file.size > TRUSTED_CA_FILE_MAX_BYTES) {
      throw new Error(t`That file is too big to be a certificate.`);
    }
    return trustedCaFileText(await file.bytes());
  } finally {
    try {
      file.delete();
    } catch {
      // Already gone; the cache is the system's to clear.
    }
  }
}
