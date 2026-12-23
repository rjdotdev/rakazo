import type { KeyObject } from "node:crypto";
import { createPrivateKey, sign } from "node:crypto";
import type { MapSnapshotProvider } from "@rakazo/adapter-kit";
import type { PageMapView } from "@rakazo/contracts";
import { getLogger } from "@rakazo/logging";

const ORIGIN = "https://snapshot.apple-mapkit.com";

/**
 * Apple Maps Web Snapshots: https://developer.apple.com/documentation/snapshots
 * Undefined, leaving maps off, unless all three settings are usable.
 */
export function mapSnapshotFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
): MapSnapshotProvider | undefined {
  const teamId = env.APPLE_MAPS_TEAM_ID?.trim();
  const keyId = env.APPLE_MAPS_KEY_ID?.trim();
  const pem = env.APPLE_MAPS_PRIVATE_KEY?.trim();
  if (!teamId || !keyId || !pem) return undefined;
  let key: KeyObject;
  try {
    // A key pasted on one line carries its line breaks as `\\n`.
    key = createPrivateKey(pem.replaceAll("\\n", "\n"));
  } catch {
    // An optional feature must not stop the server. The error is dropped: it can quote the key.
    getLogger().warn("Maps are off; APPLE_MAPS_PRIVATE_KEY is not a valid private key.");
    return undefined;
  }
  return {
    attribution: "Apple Maps",
    async snapshot(view: PageMapView, signal) {
      const query = new URLSearchParams({
        center: `${view.lat},${view.lng}`,
        z: String(view.zoom),
        size: `${view.width}x${view.height}`,
        scale: "2",
        colorScheme: view.theme,
        ...(view.lang ? { lang: view.lang } : {}),
        teamId,
        keyId,
      });
      const path = `/api/v1/snapshot?${query}`;
      // Apple checks the signature over the exact path, and requires it to be the last parameter.
      const signature = sign("sha256", Buffer.from(path), { key, dsaEncoding: "ieee-p1363" });
      const response = await request(
        `https://snapshot.apple-mapkit.com${path}&signature=${signature.toString("base64url")}`,
        { signal },
      );
      if (!response.ok) throw new Error(`Map snapshot returned ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
