/**
 * Several times a real CA certificate file, which is a few kilobytes, and small enough that its
 * base64 still fits the 16,384 characters the server takes.
 */
export const TRUSTED_CA_FILE_MAX_BYTES = 12 * 1024;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += ALPHABET[(n >> 18) & 63];
    out += ALPHABET[(n >> 12) & 63];
    out += b === undefined ? "=" : ALPHABET[(n >> 6) & 63];
    out += c === undefined ? "=" : ALPHABET[n & 63];
  }
  return out;
}

/**
 * What to send for a picked certificate file: PEM text as it is, and a binary (DER) file as
 * base64, which the server reads as well. The server decides whether it is a certificate.
 */
export function trustedCaFileText(bytes: Uint8Array): string {
  const text = new TextDecoder().decode(bytes);
  return text.includes("-----BEGIN") ? text : base64(bytes);
}
