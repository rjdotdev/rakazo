import type { Page } from "@playwright/test";
import { pageLibraries, pageViewerDocument } from "@rakazo/core/page-viewer";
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
  const [script, ...libraries] = await Promise.all([
    runtime,
    ...pageLibraries(code).map(buildPageLibrary),
  ]);
  const html = pageViewerDocument({
    runtime: script!,
    libraries,
    code,
    theme: "light",
    errorTitle: "This page could not be drawn",
  });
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
      await draw(page, html);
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
      if (name === "desktop") controls = await pressButtons(page, html);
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

/** Loads the document and waits for the page to draw: charts and 3D scenes settle after a frame. */
async function draw(page: Page, html: string) {
  await page.setContent(html);
  await page.waitForSelector("main.rk-page, .rk-error", { timeout: 15_000 });
  await page.evaluate(() =>
    document.fonts.ready.then(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    ),
  );
}

/** Each button is pressed on a freshly drawn page, so an earlier press cannot shift which one it is. */
async function pressButtons(page: Page, html: string) {
  const buttons = page.locator("main button:not([disabled])");
  const found: PageRender["facts"]["controls"] = [];
  const count = Math.min(await buttons.count(), CONTROLS_MAX);
  for (let index = 0; index < count; index++) {
    await draw(page, html);
    const button = buttons.nth(index);
    const label = ((await button.getAttribute("aria-label")) ?? (await button.innerText())).trim();
    const before = await page.locator("main").innerHTML();
    // A control the page took away, or one that cannot be clicked, is not a working one either.
    const clicked = await button.click({ timeout: 2000 }).then(
      () => true,
      () => false,
    );
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    found.push({
      label: label.slice(0, 60),
      changed: clicked && (await page.locator("main").innerHTML()) !== before,
    });
  }
  return found;
}
