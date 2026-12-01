import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chatUserBubbleColors, contrastRatio } from "@rakazo/core";
import { webDarkTokens, webLightTokens } from "@rakazo/ui-tokens";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
const rules = css.slice(css.indexOf("@property --rk-quote-flash"));

it("paints a quoted passage in the chat's own colour, never the focus-ring blue", () => {
  expect(rules).toContain("var(--chat-user)");
  // On my own bubble, which is that colour, the passage takes a deeper shade of it.
  expect(rules).toContain('[data-quote-surface="accent"]');
  expect(rules).not.toContain("var(--ring)");
});

type Rgb = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "").slice(0, 6);
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
}

function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function toOklab(hex: string): Rgb {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: Rgb): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return rgbToHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map((c) => toSrgb(Math.min(1, Math.max(0, c)))) as Rgb,
  );
}

/** Splits on commas that are not inside parentheses. */
function splitArgs(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** Resolves the colour values the highlight rules use: var(), black/white and oklab color-mix. */
function resolve(value: string, vars: Record<string, string>): string {
  const v = value.trim();
  if (v === "black") return "#000000";
  if (v === "white") return "#ffffff";
  if (v.startsWith("#")) return v.slice(0, 7);
  const variable = /^var\((--[\w-]+)\)$/.exec(v);
  if (variable) {
    const found = vars[variable[1]!];
    if (!found) throw new Error(`unknown ${variable[1]}`);
    return resolve(found, vars);
  }
  const mix = /^color-mix\(\s*in oklab,([\s\S]*)\)$/.exec(v);
  if (!mix) throw new Error(`cannot resolve ${v}`);
  const [first, second] = splitArgs(mix[1]!).map((arg) => {
    const weighted = /^([\s\S]*?)\s+(\d+(?:\.\d+)?)%$/.exec(arg);
    return weighted
      ? { color: weighted[1]!, weight: Number(weighted[2]) / 100 }
      : { color: arg, weight: undefined };
  });
  const p = first!.weight ?? (second!.weight === undefined ? 0.5 : 1 - second!.weight);
  const a = toOklab(resolve(first!.color, vars));
  const b = toOklab(resolve(second!.color, vars));
  return fromOklab([0, 1, 2].map((i) => a[i]! * p + b[i]! * (1 - p)) as Rgb);
}

/** The custom properties a rule block with this exact selector sets. */
function declarations(selector: string): Record<string, string> {
  const start = rules.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule ${selector}`);
  const body = rules.slice(rules.indexOf("{", start) + 1, rules.indexOf("}", start));
  return Object.fromEntries(
    body
      .split(";")
      .map((line) => /^\s*(--[\w-]+):\s*([\s\S]+?)\s*$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1]!, m[2]!]),
  );
}

const kebab = (key: string) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const themes = { light: webLightTokens, dark: webDarkTokens } as const;

/** Bot colours as they are stored on a bot, before the bubble deepens them for white text. */
const chatColours = {
  "default orange": "#FF781C::shape_0",
  blue: "#2A92FE::shape_0",
  purple: "#A97EFE::shape_0",
  green: "#00C972::shape_0",
  red: "#FF3E51::shape_0",
  "pale yellow": "#FFF59D::shape_0",
  "white-ish": "#F4F4F4::shape_0",
  "near-black": "#141414::shape_0",
  // A white or photo avatar keeps the theme's neutral bubble.
  "no colour": "#FFFFFF::shape_0",
};

/** Where a quoted passage can sit: my bubble, the bot's grey bubble, and bot text on the page. */
const surfaces = {
  mine: { background: "--chat-user", text: "--chat-user-foreground", accent: true },
  "grey bubble": { background: "--muted", text: "--foreground", accent: false },
  page: { background: "--background", text: "--foreground", accent: false },
} as const;

const cases = Object.entries(chatColours).flatMap(([colour, value]) =>
  Object.keys(themes).flatMap((theme) =>
    Object.keys(surfaces).map((surface) => ({ colour, value, theme, surface })),
  ),
) as {
  colour: string;
  value: string;
  theme: keyof typeof themes;
  surface: keyof typeof surfaces;
}[];

describe("a lit passage in every chat colour", () => {
  it.each(cases)("$colour, $theme, $surface: readable and visible", ({ value, theme, surface }) => {
    const vars: Record<string, string> = Object.fromEntries(
      Object.entries(themes[theme]).map(([key, hex]) => [kebab(key), hex]),
    );
    const bubble = chatUserBubbleColors(value, "bot-1");
    if (bubble) {
      vars["--chat-user"] = bubble.background;
      vars["--chat-user-foreground"] = bubble.foreground;
    }
    const where = surfaces[surface];
    Object.assign(vars, declarations("[data-quote-jump]"));
    if (where.accent)
      Object.assign(vars, declarations('[data-quote-jump][data-quote-surface="accent"]'));
    const background = resolve(`var(${where.background})`, vars);
    const text = resolve(`var(${where.text})`, vars);
    const wash = resolve("var(--rk-quote-wash)", vars);
    const line = resolve("var(--rk-quote-line)", vars);

    expect(contrastRatio(text, wash), `text ${text} on wash ${wash}`).toBeGreaterThanOrEqual(4.5);
    const fill = contrastRatio(wash, background);
    const underline = contrastRatio(line, wash);
    expect(
      fill >= 1.3 || underline >= 3,
      `wash ${wash} vs ${background} ${fill.toFixed(2)}, line ${line} on wash ${underline.toFixed(2)}`,
    ).toBe(true);
  });
});

/** The bubbles a sent reply's quote wells sit in: mine wears the chat's colour, others are grey. */
const bubbles = {
  mine: { background: "--chat-user", accent: true },
  "grey bubble": { background: "--muted", accent: false },
} as const;

const wellCases = Object.entries(chatColours).flatMap(([colour, value]) =>
  Object.keys(themes).flatMap((theme) =>
    Object.keys(bubbles).map((bubble) => ({ colour, value, theme, bubble })),
  ),
) as {
  colour: string;
  value: string;
  theme: keyof typeof themes;
  bubble: keyof typeof bubbles;
}[];

describe("a quote well in every chat colour", () => {
  it.each(wellCases)(
    "$colour, $theme, $bubble: a visible well with readable words and a visible bar",
    ({ value, theme, bubble }) => {
      const vars: Record<string, string> = Object.fromEntries(
        Object.entries(themes[theme]).map(([key, hex]) => [kebab(key), hex]),
      );
      const colours = chatUserBubbleColors(value, "bot-1");
      if (colours) {
        vars["--chat-user"] = colours.background;
        vars["--chat-user-foreground"] = colours.foreground;
      }
      Object.assign(vars, declarations(".rk-quote-wells"));
      if (bubbles[bubble].accent)
        Object.assign(vars, declarations('.rk-quote-wells[data-surface="accent"]'));
      const surface = resolve(`var(${bubbles[bubble].background})`, vars);
      const well = resolve("var(--rk-well)", vars);

      expect(well, "the well is darker than its bubble").not.toBe(surface);
      for (const words of ["--rk-well-quote", "--rk-well-text"]) {
        const colour = resolve(`var(${words})`, vars);
        expect(contrastRatio(colour, well), `${words} ${colour} on ${well}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      const bar = resolve("var(--rk-well-bar)", vars);
      expect(contrastRatio(bar, well), `bar ${bar} on ${well}`).toBeGreaterThanOrEqual(3);
    },
  );
});
