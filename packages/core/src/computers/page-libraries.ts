/** Libraries a page may import; the host adds one's script only to a page that does. Imports nothing, because the server build loads it with plain Node. */
export const PAGE_LIBRARIES = ["d3", "three"] as const;
export type PageLibrary = (typeof PAGE_LIBRARIES)[number];
