import { pageKitPalette, webDarkTokens, webLightTokens } from "@rakazo/ui-tokens";
import { createContext } from "react";
import type { DisplayFont } from "./fonts.js";
import { DISPLAY_FONTS } from "./fonts.js";

type Kind = "light" | "dark";
type Rgb = [number, number, number];

/** The colours one accent becomes in a theme: as text, as a fill, and the ink that reads on a fill. */
type BrandTones = { text: string; fill: string; ink: string };
export type Brand = { accent: string; font?: DisplayFont } & Record<Kind, BrandTones>;

export const isDisplayFont = (value: unknown): value is DisplayFont =>
  typeof value === "string" && Object.hasOwn(DISPLAY_FONTS, value);

/** The face is a separate script the host adds (`pageLibraries`); until it loads the fallback shows. */
export const displayStack = (font: DisplayFont) =>
  `"${DISPLAY_FONTS[font].family}",${DISPLAY_FONTS[font].fallback}`;

export const BrandContext = createContext<Brand | null>(null);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function parse(color: string): Rgb | null {
  const text = color.trim();
  if (!HEX.test(text)) return null;
  const full = text.length === 4 ? [...text.slice(1)].map((c) => c + c).join("") : text.slice(1);
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as Rgb;
}

const hex = (rgb: Rgb) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

function luminance([r, g, b]: Rgb) {
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgb, b: Rgb) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const mix = (from: Rgb, to: Rgb, amount: number) =>
  from.map((c, i) => c + (to[i]! - c) * amount) as Rgb;

/** The accent, moved toward the page's ink until it reads at `ratio` against the background. */
function reach(accent: Rgb, background: Rgb, ink: Rgb, ratio: number): Rgb {
  for (let amount = 0; amount <= 1; amount += 0.05) {
    const candidate = mix(accent, ink, amount);
    if (contrast(candidate, background) >= ratio) return candidate;
  }
  return ink;
}

// The theme's own background and ink, so an accent is judged against what it sits on.
const tokens = { light: webLightTokens, dark: webDarkTokens };
const colorOf = (value: string, fallback: Rgb) => parse(value.slice(0, 7)) ?? fallback;
const BACKGROUND: Record<Kind, Rgb> = {
  light: colorOf(tokens.light.background, [255, 255, 255]),
  dark: colorOf(tokens.dark.background, [0, 0, 0]),
};
const INK: Record<Kind, Rgb> = {
  light: colorOf(tokens.light.foreground, [0, 0, 0]),
  dark: colorOf(tokens.dark.foreground, [255, 255, 255]),
};
const DARK_INK = INK.light;
const LIGHT_INK = colorOf(pageKitPalette.shared.onColor, [255, 255, 255]);

/**
 * One accent for both themes. Text takes the accent at a readable contrast (4.5:1) and a fill at
 * a visible one (3:1), each moved toward the theme's ink only as far as needed, with a black or
 * white ink for what sits on the fill. Anything that is not a plain hex colour is no accent.
 */
export function brandFor(accent: unknown, font?: unknown): Brand | null {
  const rgb = typeof accent === "string" ? parse(accent) : null;
  if (!rgb) return null;
  const tones = (kind: Kind): BrandTones => {
    const fill = reach(rgb, BACKGROUND[kind], INK[kind], 3);
    return {
      text: hex(reach(rgb, BACKGROUND[kind], INK[kind], 4.5)),
      fill: hex(fill),
      ink: hex(contrast(fill, LIGHT_INK) >= contrast(fill, DARK_INK) ? LIGHT_INK : DARK_INK),
    };
  };
  return {
    accent: hex(rgb),
    font: isDisplayFont(font) ? font : undefined,
    light: tones("light"),
    dark: tones("dark"),
  };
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
.rk-page[data-font] :is(.rk-title,.rk-heading,.rk-metric-value,.rk-statement-figure){font-family:var(--rk-display)}
.rk-page[data-font] .rk-statement[data-lead] .rk-statement-text{font-family:var(--rk-display)}
.rk-logo{display:block;max-width:10rem;max-height:2.75rem;width:auto;height:auto;object-fit:contain;object-position:left center}
`;
