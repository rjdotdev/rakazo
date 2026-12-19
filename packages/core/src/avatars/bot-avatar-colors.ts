import type { BotColorDef } from "@rakazo/contracts";
import { BOT_COLOR_LIST, botPaletteColor, parseBotAvatarValue } from "@rakazo/contracts";
import { contrastingTint, contrastRatio, expandHex } from "./color-contrast.js";

export { contrastRatio, expandHex };

/** Shared identity color for Avatar Studio reset/fallback (Executive Violet). */
export const DEFAULT_BOT_AVATAR_COLOR = BOT_COLOR_LIST.find((color) => color.id === "violet")!.hex;

/** The bots the invite artwork draws, in order; white would vanish on a light page. */
export const INVITE_AVATAR_COLORS: readonly string[] = (
  ["violet", "green", "orange", "cyan", "blue"] as const
).map((id) => BOT_COLOR_LIST.find((color) => color.id === id)!.hex);

export function shippedHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

export function shippedRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 1831565813) | 0;
    let next = Math.imul(value ^ (value >>> 15), 1 | value);
    next = (next + Math.imul(next ^ (next >>> 7), 61 | next)) ^ next;
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

export function resolvePersonaColorDef(
  identity: string,
  explicitColor?: string | null,
): BotColorDef {
  if (explicitColor) {
    if (explicitColor.includes("::")) {
      const parsed = parseBotAvatarValue(explicitColor);
      if (parsed.kind === "shape" || parsed.kind === "color") explicitColor = parsed.color;
    }
    const clean = explicitColor.toLowerCase();
    const foundById = botPaletteColor(explicitColor);
    if (foundById) return foundById;
    const foundByHex = BOT_COLOR_LIST.find(
      (c) => c.hex.toLowerCase() === clean || c.previousHex?.toLowerCase() === clean,
    );
    if (foundByHex) return foundByHex;
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(explicitColor)) {
      return { id: "custom", name: "Custom", hex: explicitColor };
    }
  }
  const seed = (shippedHash(identity) ^ Math.imul(1, 2654435769)) >>> 0;
  const index = Math.floor(shippedRandom((seed ^ 2654435769) >>> 0)() * BOT_COLOR_LIST.length);
  return BOT_COLOR_LIST[index % BOT_COLOR_LIST.length] ?? BOT_COLOR_LIST[0]!;
}

/** Enough for white text while keeping the bubble close to the avatar's color. */
const BUBBLE_TEXT_CONTRAST = 3;
const LIGHT_TEXT = "#FFFFFF";

/**
 * Your messages in a bot's chat wear that bot's color under white text, deepened only as far as
 * 3:1 contrast so the bubble still matches the avatar. The color darkens in OKLCH so it keeps its
 * hue and saturation instead of turning muddy. Photo and white avatars keep the neutral bubble.
 */
export function chatUserBubbleColors(
  avatarValue: string,
  identity: string,
): { background: string; foreground: string } | undefined {
  const parsed = parseBotAvatarValue(avatarValue);
  if (parsed.kind === "image") return undefined;
  const def = resolvePersonaColorDef(identity, parsed.kind === "other" ? undefined : parsed.color);
  if (def.id === "white") return undefined;
  const background = contrastingTint(
    `#${expandHex(def.hex)}`.toUpperCase(),
    LIGHT_TEXT,
    BUBBLE_TEXT_CONTRAST,
    "#000000",
  );
  return { background, foreground: LIGHT_TEXT };
}

/** Keep the avatar hue while making small sender labels readable on the chat surface. */
export function botNameColor(
  hex: string | undefined,
  surface: { muted: string; foreground: string },
) {
  return contrastingTint(hex, surface.muted, 4.5, surface.foreground);
}

/**
 * Which ink a bot's eyes take. They are cut-outs in the page color (dark in dark mode, light in
 * light mode), unless the body is pale or dark enough that the cut-out would fade in one theme;
 * then they stay the ink that contrasts with the body. Amber, emerald and cyan are pale enough.
 */
export function botEyeTone(bodyHex: string): "page" | "dark" | "light" {
  if (contrastRatio(bodyHex, "#FFFFFF") < 2.4) return "dark";
  if (contrastRatio(bodyHex, "#000000") < 2) return "light";
  return "page";
}

/** The eye ink {@link botEyeTone} picks, on a page with these two colors. */
export function botEyeInk(bodyColor: string, page: { background: string; foreground: string }) {
  const tone = botEyeTone(bodyColor);
  if (tone === "page") return page.background;
  const [darker, lighter] =
    contrastRatio(page.background, "#FFFFFF") > contrastRatio(page.foreground, "#FFFFFF")
      ? [page.background, page.foreground]
      : [page.foreground, page.background];
  return tone === "dark" ? darker : lighter;
}
