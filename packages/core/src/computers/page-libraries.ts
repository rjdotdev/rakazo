/**
 * Scripts a page adds to its document only when it needs them: the libraries it may import, and
 * the display faces it may pick. Each is its own script, so every other page pays nothing for it.
 * Imports nothing, because the server build loads it with plain Node.
 */
export const PAGE_LIBRARIES = ["d3", "three", "font-serif", "font-grotesk", "font-mono"] as const;
export type PageLibrary = (typeof PAGE_LIBRARIES)[number];
