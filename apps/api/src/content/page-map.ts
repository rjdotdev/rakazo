import type { MapSnapshotProvider } from "@rakazo/adapter-kit";
import type { PageMapPicture, PageMapView } from "@rakazo/contracts";
import { ClientError, deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";

const TIMEOUT_MS = 10_000;

/** One picture from the configured map service. Nothing is stored: map data is not ours to keep. */
export async function drawPageMap(
  provider: MapSnapshotProvider | undefined,
  view: PageMapView,
): Promise<PageMapPicture> {
  const unavailable = new ClientError("SERVICE_UNAVAILABLE", "The map is unavailable");
  if (!provider) throw unavailable;
  try {
    const png = await provider.snapshot(view, deadlineSignal(TIMEOUT_MS));
    return {
      image: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
      attribution: provider.attribution,
    };
  } catch (error) {
    getLogger().warn("map snapshot failed", {
      reason: error instanceof Error ? error.message : "unknown",
    });
    throw unavailable;
  }
}
