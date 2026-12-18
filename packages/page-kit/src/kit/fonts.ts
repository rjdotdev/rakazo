/** The display faces a page may pick: Latin, one weight each. `runtime-build.ts` embeds the font files, since a page loads nothing. */
export const DISPLAY_FONTS = {
  serif: { family: "Fraunces", fallback: "Georgia,serif" },
  grotesk: {
    family: "Space Grotesk",
    fallback: "system-ui,sans-serif",
  },
  mono: {
    family: "JetBrains Mono",
    fallback: "ui-monospace,Menlo,monospace",
  },
} as const;
export type DisplayFont = keyof typeof DISPLAY_FONTS;
