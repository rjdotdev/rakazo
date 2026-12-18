import { useIsFocused } from "expo-router";
import { useSpaceChanges } from "../api/roster-signals";
import { queryClient } from "../query/query";

/** Reads again what a change to pages may have moved; `onChange` is the open page's own read. */
export function usePageReviewSignals(onChange?: () => void) {
  const focused = useIsFocused();
  useSpaceChanges(
    "pages",
    () => {
      onChange?.();
      return queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey.some(
            (key) =>
              typeof key === "string" &&
              (key.startsWith("pageReviews/") || key.startsWith("pages/")),
          ),
      });
    },
    focused,
  );
}
