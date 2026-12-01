/**
 * Experiment, not a setting: in a development build, opening the app with `?quoteLayout=vertical`
 * stacks quote cards top to bottom for the rest of the tab's session. Production always gets the
 * row.
 */
const KEY = "rk-quote-layout";

export function quoteCardsVertical(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  const asked = new URLSearchParams(window.location.search).get("quoteLayout");
  if (asked) window.sessionStorage.setItem(KEY, asked);
  return window.sessionStorage.getItem(KEY) === "vertical";
}

/** The list classes of the vertical stack: full-width cards, scrolling within about 40% of the view. */
export const verticalQuoteList =
  "max-h-[40vh] w-full flex-col snap-y overflow-x-hidden overflow-y-auto scroll-fade-y scroll-fade-8 [&>li]:w-full";
