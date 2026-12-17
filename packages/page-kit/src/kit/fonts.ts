/** The display faces a page may pick: Latin, one weight each, embedded because a page loads nothing. */
export const DISPLAY_FONTS = {
  serif: { family: "Fraunces", fallback: "Georgia,serif", file: "fraunces-600.woff2" },
  grotesk: {
    family: "Space Grotesk",
    fallback: "system-ui,sans-serif",
    file: "space-grotesk-600.woff2",
  },
  mono: {
    family: "JetBrains Mono",
    fallback: "ui-monospace,Menlo,monospace",
    file: "jetbrains-mono-600.woff2",
  },
} as const;
export type DisplayFont = keyof typeof DISPLAY_FONTS;
