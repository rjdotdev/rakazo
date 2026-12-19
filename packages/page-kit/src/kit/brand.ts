import { contrastingTint, contrastRatio } from "@rakazo/core/color-contrast";
import { pageKitPalette, webDarkTokens, webLightTokens } from "@rakazo/ui-tokens";
import { createContext } from "react";

type Kind = "light" | "dark";

/** The colours one accent becomes in a theme: as text, as a fill, and the ink that reads on a fill. */
type BrandTones = { text: string; fill: string; ink: string };
export type Brand = { accent: string } & Record<Kind, BrandTones>;

export const DISPLAY_FONTS = {
  serif: '"Fraunces",ui-serif,Georgia,serif',
  mono: '"JetBrains Mono",ui-monospace,monospace',
  grotesk: '"Space Grotesk",system-ui,sans-serif',
} as const;

export const BrandContext = createContext<Brand | null>(null);

const surface = (kind: Kind) => (kind === "light" ? webLightTokens : webDarkTokens);
const LIGHT_INK = pageKitPalette.shared.onColor;

/**
 * One accent for both themes: text at a readable contrast (4.5:1) and a fill at a visible one
 * (3:1), each moved toward the theme's ink only as far as needed, with the ink that reads on the fill.
 */
export function brandFor(accent: string): Brand {
  const tones = (kind: Kind): BrandTones => {
    const { background, foreground } = surface(kind);
    const fill = contrastingTint(accent, background.slice(0, 7), 3, foreground.slice(0, 7));
    const dark = webLightTokens.foreground.slice(0, 7);
    return {
      text: contrastingTint(accent, background.slice(0, 7), 4.5, foreground.slice(0, 7)),
      fill,
      ink: contrastRatio(fill, LIGHT_INK) >= contrastRatio(fill, dark) ? LIGHT_INK : dark,
    };
  };
  return { accent, light: tones("light"), dark: tones("dark") };
}

/** The variables a branded page sets on its own element; the sheet below picks by theme. */
export function brandVariables(brand: Brand): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const kind of ["light", "dark"] as const) {
    for (const [name, value] of Object.entries(brand[kind]))
      vars[`--rk-brand-${name}-${kind}`] = value;
  }
  return vars;
}

const use = (kind: Kind) =>
  `--rk-accent:var(--rk-brand-text-${kind});--rk-c1:var(--rk-brand-fill-${kind});--rk-on-c1:var(--rk-brand-ink-${kind});--rk-primary:var(--rk-brand-fill-${kind});--rk-primary-ink:var(--rk-brand-ink-${kind});--rk-primary-hover:color-mix(in srgb,var(--rk-brand-fill-${kind}) 86%,var(--foreground))`;

export const BRAND_CSS = `
.rk-page[data-brand]{${use("dark")}}
[data-theme="light"] .rk-page[data-brand]{${use("light")}}
@media print{.rk-page[data-brand]{${use("light")}}}
.rk-page[data-brand] .rk-header::before{content:"";display:block;width:2.5rem;height:4px;border-radius:2px;background:var(--rk-accent)}
${Object.entries(DISPLAY_FONTS)
  .map(([name, stack]) => `.rk-page[data-font="${name}"]{--rk-display:${stack}}`)
  .join("")}
.rk-page[data-font] :is(.rk-title,.rk-heading,.rk-metric-value,.rk-statement-figure,.rk-statement[data-lead] .rk-statement-text){font-family:var(--rk-display)}
.rk-logo{display:block;max-width:10rem;max-height:2.75rem;width:auto;height:auto;object-fit:contain;object-position:left center}
`;
