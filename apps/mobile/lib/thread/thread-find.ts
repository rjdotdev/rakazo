import { t } from "@lingui/core/macro";
import { SEARCH_HITS_MAX } from "@rakazo/contracts";
import { useEffect, useState } from "react";
import { errorText } from "../api/user-error";
import { useSearch } from "../search/use-search";

/** Finds text in one chat and jumps to its newest match; steps go from there to older ones. */
export function useThreadFind(
  chat: { botId?: string; groupId?: string },
  jump: (messageId: string) => Promise<void>,
) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [jumpError, setJumpError] = useState<string | null>(null);
  const { hits, loading, error, retry } = useSearch(query, { kind: "message", ...chat });

  const show = async (next: number) => {
    setIndex(next);
    setJumpError(null);
    const messageId = hits[next]?.messageId;
    try {
      if (messageId) await jump(messageId);
    } catch (reason) {
      setJumpError(errorText(reason, t`Could not open message`));
    }
  };
  useEffect(() => void show(0), [hits]);

  const total = hits.length === SEARCH_HITS_MAX ? `${hits.length}+` : hits.length;
  const place = hits.length ? `${index + 1}/${total}` : "";
  return {
    query,
    setQuery,
    /** The place among the matches, empty without any; null until a search has finished. */
    position: query.trim() && !loading && !error ? place : null,
    step: (by: 1 | -1) => {
      if (hits.length) void show((index + by + hits.length) % hits.length);
    },
    error,
    retry: { onPress: retry, busy: loading },
    jumpError,
  };
}
