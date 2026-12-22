import type { PageMapView } from "@rakazo/contracts";
import { useMemo } from "react";
import type { RpcClient } from "../query/rpc";

/** Draws the maps of an open page, as the person viewing it. */
export function usePageMap(
  rpc: RpcClient,
  page: { id: string; viewerSpaceId?: string } | undefined,
) {
  const pageId = page?.id;
  const viewerSpaceId = page?.viewerSpaceId;
  return useMemo(
    () =>
      pageId === undefined
        ? undefined
        : (view: PageMapView) =>
            rpc.pages.map({ ...view, pageId }, { context: { spaceId: viewerSpaceId } }),
    [rpc, pageId, viewerSpaceId],
  );
}
