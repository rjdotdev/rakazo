import type { PageMapView } from "@rakazo/contracts";
import { captureApiRequestContext, rpc } from "../api/api";

/** One map picture for an open page, asked for as the person using this app. */
export async function readPageMap(page: { id: string; viewerSpaceId?: string }, view: PageMapView) {
  return rpc(
    "pages/map",
    { ...view, pageId: page.id },
    {
      requestContext: page.viewerSpaceId
        ? await captureApiRequestContext(page.viewerSpaceId)
        : undefined,
    },
  );
}
