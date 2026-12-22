import type { PageMapView } from "@rakazo/contracts";

/** Draws one still map picture. Off until an operator configures a service. */
export interface MapSnapshotProvider {
  /** The credit shown beside every picture. */
  readonly attribution: string;
  /**
   * A PNG of the view in Web Mercator, where the world is `256 * 2 ** zoom` CSS pixels wide.
   * A page places its pins with that scale.
   */
  snapshot(view: PageMapView, signal: AbortSignal): Promise<Uint8Array>;
}
