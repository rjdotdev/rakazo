export const PAGE_MODULES_EXTRA = ["d3", "three"] as const;
export const PAGE_LIBRARIES = [
  ...PAGE_MODULES_EXTRA,
  "font-serif",
  "font-mono",
  "font-grotesk",
] as const;
export type PageLibrary = (typeof PAGE_LIBRARIES)[number];
