import { t } from "@lingui/core/macro";
import type { SearchHit } from "@rakazo/contracts";
import { normalizeSpaceSearchQuery } from "@rakazo/core";
import { rpc } from "../api/api";

/** All that a server from before scopes returns, so with this many it may have left some out. */
const UNSCOPED_HITS_MAX = 25;

export type SearchScope = { kind?: SearchHit["kind"]; botId?: string; groupId?: string };

export async function querySpaceSearch(
  q: string,
  signal?: AbortSignal,
  scope: SearchScope = {},
): Promise<SearchHit[]> {
  const query = normalizeSpaceSearchQuery(q);
  if (!query) return [];
  const result = await rpc("search/query", { q: query, ...scope }, { signal });
  const hits = result.hits.filter((hit) => !scope.kind || hit.kind === scope.kind);
  // A server from before scopes ignores them and answers with its first hits from everywhere.
  if (
    (scope.botId || scope.groupId) &&
    (hits.some((hit) => hit.botId !== scope.botId || hit.groupId !== scope.groupId) ||
      (hits.length < result.hits.length && result.hits.length >= UNSCOPED_HITS_MAX))
  )
    throw new Error(t`Update your server to find text in a chat.`);
  return hits;
}
