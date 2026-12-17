// @vitest-environment jsdom
import { webDarkTokens, webLightTokens } from "@rakazo/ui-tokens";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { brandFor } from "./brand.js";
import { Page } from "./layout.js";
import { setPageImages } from "./media.js";
import { useTheme } from "./theme.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const channel = (value: number) => {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

describe("a page's brand", () => {
  it("keeps one accent readable as text and visible as a fill in both themes", () => {
    for (const accent of ["#f5c518", "#101a4b", "#c2410c", "#0f0", "#ffffff", "#000"]) {
      const brand = brandFor(accent)!;
      expect(
        contrast(brand.light.text, webLightTokens.background.slice(0, 7)),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(brand.dark.text, webDarkTokens.background.slice(0, 7)),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(brand.light.fill, webLightTokens.background.slice(0, 7)),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(brand.dark.fill, webDarkTokens.background.slice(0, 7)),
      ).toBeGreaterThanOrEqual(3);
      expect(contrast(brand.light.ink, brand.light.fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(brand.dark.ink, brand.dark.fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("takes only a plain hex colour and a face from the set", () => {
    for (const bad of [
      "red",
      "#12345",
      "url(https://x.test/a)",
      "#fff; background:red",
      3,
      null,
      {},
    ]) {
      expect(brandFor(bad)).toBeNull();
    }
    expect(brandFor("#c2410c", "serif")?.font).toBe("serif");
    expect(brandFor("#c2410c", "Comic Sans")?.font).toBeUndefined();
  });

  it("brands the page's own element, its logo and its theme values, and nothing without an accent", async () => {
    setPageImages({ logo: "data:image/png;base64,AAAA" });
    let accent = "";
    function Probe() {
      accent = useTheme().text.accent;
      return null;
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <Page title="Greenhouse" accent="#c2410c" font="serif" logo="image:logo">
          <Probe />
        </Page>,
      );
    });
    const main = host.querySelector<HTMLElement>("main.rk-page")!;
    expect(main.dataset.brand).toBeDefined();
    expect(main.dataset.font).toBe("serif");
    expect(main.style.getPropertyValue("--rk-brand-fill-dark")).toMatch(/^#[0-9a-f]{6}$/);
    expect(main.style.getPropertyValue("--rk-display")).toContain("Fraunces");
    expect(host.querySelector<HTMLImageElement>("img.rk-logo")?.src).toContain("data:image/png");
    expect(accent).toMatch(/^#[0-9a-f]{6}$/);

    await act(async () => {
      root.render(
        <Page title="Plain" accent="red" font={"nope" as never} logo="https://x.test/logo.png">
          <Probe />
        </Page>,
      );
    });
    const plain = host.querySelector<HTMLElement>("main.rk-page")!;
    expect(plain.dataset.brand).toBeUndefined();
    expect(plain.dataset.font).toBeUndefined();
    expect(host.querySelector("img.rk-logo")).toBeNull();
    root.unmount();
    host.remove();
  });
});
