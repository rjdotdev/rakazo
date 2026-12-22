import { createPrivateKey, sign } from "node:crypto";
import type { MapSnapshotProvider } from "@rakazo/adapter-kit";
import type { PageMapView } from "@rakazo/contracts";
import { getLogger } from "@rakazo/logging";

const ORIGIN = "https://snapshot.apple-mapkit.com";

/** Apple Maps Web Snapshots: https://developer.apple.com/documentation/snapshots */
export function createAppleMapSnapshot(
  credentials: { teamId: string; keyId: string; privateKey: string },
  request: typeof fetch = fetch,
): MapSnapshotProvider {
  // A key pasted on one line carries its line breaks as `\n`.
  const key = createPrivateKey(credentials.privateKey.replaceAll("\\n", "\n"));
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
        teamId: credentials.teamId,
        keyId: credentials.keyId,
      });
      const path = `/api/v1/snapshot?${query}`;
      // Apple checks the signature over the exact path, and requires it to be the last parameter.
      const signature = sign("sha256", Buffer.from(path), { key, dsaEncoding: "ieee-p1363" });
      const response = await request(
        `${ORIGIN}${path}&signature=${signature.toString("base64url")}`,
        { signal },
      );
      if (!response.ok) throw new Error(`Map snapshot returned ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

/** The configured map service, or undefined when none is set up. */
export function mapSnapshotFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MapSnapshotProvider | undefined {
  const teamId = env.APPLE_MAPS_TEAM_ID?.trim();
  const keyId = env.APPLE_MAPS_KEY_ID?.trim();
  const privateKey = env.APPLE_MAPS_PRIVATE_KEY?.trim();
  if (!teamId || !keyId || !privateKey) return undefined;
  try {
    return createAppleMapSnapshot({ teamId, keyId, privateKey });
  } catch {
    // An optional feature must not stop the server. The error is dropped: it can quote the key.
    getLogger().warn("Maps are off; APPLE_MAPS_PRIVATE_KEY is not a valid private key.");
    return undefined;
  }
}
