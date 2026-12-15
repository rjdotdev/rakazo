import { describe, expect, it } from "vitest";
import { trustedCaFileText } from "./trusted-ca-file.js";

describe("trustedCaFileText", () => {
  it("sends PEM text as it is", () => {
    const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    expect(trustedCaFileText(new TextEncoder().encode(pem))).toBe(pem);
  });

  it("sends a binary file as base64, padded like Node's", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 255]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 0x80) & 0xff);
      expect(trustedCaFileText(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
  });
});
