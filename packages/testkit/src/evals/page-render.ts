import { pageLibraries } from "@rakazo/core/page-viewer";
import { pageViewerCode } from "@rakazo/page-kit/compile";
import { buildPageLibrary, buildPageRuntime } from "@rakazo/page-kit/runtime-build";
import type { JudgeImage } from "./judge.js";

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;
/** A screenshot stops here, so a very long page stays a picture a judge can read. */
const SHOT_MAX_HEIGHT = 2600;
const CONTROLS_MAX = 12;

export type PageRender = {
  /** The page as a reader sees it, by viewport. */
  images: JudgeImage[];
  facts: {
    /** What the page's own error screen says, when it could not draw. */
    error?: string;
    height: { desktop: number; mobile: number };
    /** Whether the phone-width page scrolls sideways. */
    overflowsMobile: boolean;
    /** Each button pressed once on the desktop page, and whether the page changed in answer. */
    controls: Array<{ label: string; changed: boolean }>;
  };
};

let runtime: Promise<string> | undefined;

/**
 * Draws a saved page's source in the real page runtime, in a browser, at desktop and phone width,
 * and presses its buttons. Playwright loads only when an eval renders a page.
 */
export async function renderPage(source: string): Promise<PageRender> {
  const { chromium } = await import("@playwright/test");
  runtime ??= buildPageRuntime();
  const code = pageViewerCode(source);
  // The libraries and display faces the page imports, as the app adds them.
  const scripts = await Promise.all([runtime, ...pageLibraries(code).map(buildPageLibrary)]);
  const tags = scripts
    .map((text) => `<script>${text.replaceAll("</script", "<\\/script")}</script>`)
    .join("");
  const boot = JSON.stringify({
    code,
    theme: "light",
    errorTitle: "This page could not be drawn",
  }).replaceAll("<", "\\u003c");
  const html = `<!doctype html><html><body><div id="root"></div>${tags}<script>RakazoPage.mount(${boot});</script></body></html>`;
  const browser = await chromium.launch();
  try {
    const images: JudgeImage[] = [];
    const heights = { desktop: 0, mobile: 0 };
    let error: string | undefined;
    let overflowsMobile = false;
    let controls: PageRender["facts"]["controls"] = [];
    for (const { name, width, height } of VIEWPORTS) {
      const page = await browser.newPage({
        viewport: { width, height },
        reducedMotion: "reduce",
        // The product's frame has no network; model-written page code gets none here either.
        offline: true,
      });
      await page.setContent(html);
      await page.waitForSelector("main.rk-page, .rk-error", { timeout: 15_000 });
      // Charts measure themselves after the first paint, and a 3D scene needs a frame or two.
      await page.waitForTimeout(800);
      error ??=
        (await page
          .locator(".rk-error")
          .first()
          .textContent({ timeout: 500 })
          .catch(() => null)) || undefined;
      const size = await page.evaluate(() => ({
        height: document.documentElement.scrollHeight,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      }));
      heights[name] = size.height;
      if (name === "mobile") overflowsMobile = size.overflow;
      const shot = await page.screenshot({
        type: "jpeg",
        quality: 60,
        fullPage: true,
        clip: { x: 0, y: 0, width, height: Math.min(size.height, SHOT_MAX_HEIGHT) },
      });
      images.push({ name: `${name}.jpg`, mimeType: "image/jpeg", base64: shot.toString("base64") });
      if (name === "desktop") controls = await pressButtons(page);
      await page.close();
    }
    return {
      images,
      facts: { ...(error ? { error } : {}), height: heights, overflowsMobile, controls },
    };
  } finally {
    await browser.close();
  }
}

async function pressButtons(page: import("@playwright/test").Page) {
  const buttons = page.locator("main button:not([disabled])");
  const found: PageRender["facts"]["controls"] = [];
  const count = Math.min(await buttons.count(), CONTROLS_MAX);
  for (let index = 0; index < count; index++) {
    const button = buttons.nth(index);
    const label = ((await button.getAttribute("aria-label")) ?? (await button.innerText())).trim();
    const before = await page.locator("main").innerHTML();
    // A control the page took away, or one that cannot be clicked, is not a working one either.
    const clicked = await button.click({ timeout: 2000 }).then(
      () => true,
      () => false,
    );
    await page.waitForTimeout(150);
    found.push({
      label: label.slice(0, 60),
      changed: clicked && (await page.locator("main").innerHTML()) !== before,
    });
  }
  return found;
}
