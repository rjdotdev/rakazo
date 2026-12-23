import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mapSnapshotFromEnv } from "./apple-map-snapshot.js";

describe("Apple map snapshot", () => {
  it("stays off, without stopping the server, when the key is malformed", () => {
    const env = { APPLE_MAPS_TEAM_ID: "T", APPLE_MAPS_KEY_ID: "K", APPLE_MAPS_PRIVATE_KEY: "bad" };
    expect(mapSnapshotFromEnv(env)).toBeUndefined();
  });

  it("signs the exact path it sends, with the signature last", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    let requested = "";
    const provider = mapSnapshotFromEnv(
      {
        APPLE_MAPS_TEAM_ID: "TEAM",
        APPLE_MAPS_KEY_ID: "KEY",
        // As an operator writes it on one line of an env file.
        APPLE_MAPS_PRIVATE_KEY: privateKey
          .export({ type: "pkcs8", format: "pem" })
          .toString()
          .replaceAll("\n", "\\n"),
      },
      async (url) => {
        requested = String(url);
        return new Response(new Uint8Array([1]));
      },
    )!;
    await provider.snapshot(
      { lat: 37.33, lng: -122, zoom: 12, width: 640, height: 360, theme: "dark" },
      new AbortController().signal,
    );
    const url = new URL(requested);
    const [signed, signature] = `${url.pathname}${url.search}`.split("&signature=");
    expect(signed).toBe(
      "/api/v1/snapshot?center=37.33%2C-122&z=12&size=640x360&scale=2&colorScheme=dark&teamId=TEAM&keyId=KEY",
    );
    expect(
      verify(
        "sha256",
        Buffer.from(signed!),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
  });
});
