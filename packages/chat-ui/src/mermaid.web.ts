import { bestEffort } from "@rakazo/logging/best-effort";
import type { ResolvedAppearance } from "@rakazo/ui-tokens";
import { webTokensForAppearance } from "@rakazo/ui-tokens";
import type mermaid from "mermaid";
import { useEffect, useState, useSyncExternalStore } from "react";
import { downloadBlob } from "./download.web";
import { chatMermaidConfig, sizedMermaidSvg } from "./mermaid";

type Mermaid = typeof mermaid;

// Mermaid is large. It loads the first time a message contains a diagram, never with the chat.
let mermaidLoad: Promise<Mermaid> | undefined;

function loadMermaid(): Promise<Mermaid> {
  mermaidLoad ??= import("mermaid").then(
    (module) => module.default,
    (error: unknown) => {
      // A failed chunk load is retried by the next diagram instead of failing every later one.
      mermaidLoad = undefined;
      throw error;
    },
  );
  return mermaidLoad;
}

// Mermaid keeps one global config, so one diagram renders at a time with its own theme.
let renderQueue: Promise<unknown> = Promise.resolve();

function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = renderQueue.then(task, task);
  renderQueue = run.catch(() => undefined);
  return run;
}

export const MERMAID_RENDER_TIMEOUT_MS = 15_000;

const MAX_RENDERED = 64;
// Source that does not parse is remembered as null, so it is not parsed again on every redraw.
const rendered = new Map<string, string | null>();
let renderCount = 0;

function renderKey(source: string, appearance: ResolvedAppearance) {
  return `${appearance}\n${source}`;
}

function remember(key: string, svg: string | null) {
  rendered.delete(key);
  rendered.set(key, svg);
  if (rendered.size > MAX_RENDERED) {
    const oldest = rendered.keys().next().value;
    if (oldest !== undefined) rendered.delete(oldest);
  }
}

/** The diagram as SVG markup, or null when the source is not a diagram Mermaid can draw. */
export function renderMermaidSvg(
  source: string,
  appearance: ResolvedAppearance,
): Promise<string | null> {
  const key = renderKey(source, appearance);
  const known = rendered.get(key);
  if (known !== undefined) return Promise.resolve(known);
  return inTurn(async () => {
    // The same diagram twice on screen queues twice; the second takes the first one's drawing.
    const drawn = rendered.get(key);
    if (drawn !== undefined) return drawn;
    const load = loadMermaid();
    const id = `rk-mermaid-${++renderCount}`;
    let loading = true;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      // Mermaid measures in a scratch node on <body>; a throw can leave it behind.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    };
    const draw = async () => {
      const mermaid = await load;
      loading = false;
      if (timedOut) return null;
      mermaid.initialize(chatMermaidConfig(webTokensForAppearance(appearance), appearance));
      try {
        if ((await mermaid.parse(source, { suppressErrors: true })) && !timedOut) {
          return (await mermaid.render(id, source)).svg;
        }
        return null;
      } catch {
        return null;
      } finally {
        cleanup();
      }
    };
    try {
      const svg = await Promise.race([
        draw(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            if (loading && mermaidLoad === load) mermaidLoad = undefined;
            resolve(null);
          }, MERMAID_RENDER_TIMEOUT_MS);
        }),
      ]);
      // A later mount may retry a timed-out chunk load or render.
      if (!timedOut) remember(key, svg);
      return svg;
    } finally {
      clearTimeout(timer);
      cleanup();
    }
  });
}

const PNG_MIME_TYPE = "image/png";
const SVG_MIME_TYPE = "image/svg+xml;charset=utf-8";
const DIAGRAM_PNG_FILENAME = "diagram.png";
const PNG_MIN_SCALE = 2;
const PNG_PADDING_PX = 24;
const PNG_MAX_SIDE_PX = 8_192;
const PNG_MAX_PIXELS = 16_777_216;

function readMermaidAppearance(): ResolvedAppearance {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

type CopyMermaidPngResult = "copied" | "clipboard-failed" | "render-failed";

/** True when this browser supports writing PNG images to the clipboard. */
export function canCopyPngImage(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.write !== "function" ||
    typeof ClipboardItem !== "function"
  ) {
    return false;
  }
  return typeof ClipboardItem.supports !== "function" || ClipboardItem.supports(PNG_MIME_TYPE);
}

/**
 * Rasterizes a rendered Mermaid SVG to a high-DPI PNG blob on a theme-matched background.
 * Downscales large diagrams to fit browser canvas limits; returns null when the SVG lacks usable
 * dimensions or the browser cannot draw it.
 */
export async function mermaidSvgToPngBlob(
  svg: string,
  background = webTokensForAppearance(readMermaidAppearance()).card,
): Promise<Blob | null> {
  const sized = sizedMermaidSvg(svg);
  if (!sized) return null;
  const requestedScale = Math.max(
    PNG_MIN_SCALE,
    (typeof window === "undefined" ? 1 : window.devicePixelRatio) || 1,
  );
  const totalWidth = sized.width + PNG_PADDING_PX * 2;
  const totalHeight = sized.height + PNG_PADDING_PX * 2;
  if (!(totalWidth > 0 && totalHeight > 0) || !Number.isFinite(totalWidth * totalHeight)) {
    return null;
  }
  const scale = Math.min(
    requestedScale,
    PNG_MAX_SIDE_PX / totalWidth,
    PNG_MAX_SIDE_PX / totalHeight,
    Math.sqrt(PNG_MAX_PIXELS / (totalWidth * totalHeight)),
  );
  const canvasWidth = Math.floor(totalWidth * scale);
  const canvasHeight = Math.floor(totalHeight * scale);
  if (!(canvasWidth > 0 && canvasHeight > 0)) return null;

  let objectUrl: string | undefined;
  try {
    objectUrl = URL.createObjectURL(new Blob([sized.markup], { type: SVG_MIME_TYPE }));
    const src = objectUrl;
    const image = await new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = src;
    });
    if (!image) return null;

    const canvas = document.createElement("canvas");
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const context = canvas.getContext("2d");
    if (!context) return null;

    context.scale(scale, scale);
    context.fillStyle = background;
    context.fillRect(0, 0, totalWidth, totalHeight);
    context.drawImage(image, PNG_PADDING_PX, PNG_PADDING_PX, sized.width, sized.height);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, PNG_MIME_TYPE);
    });
  } catch {
    return null;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** Copies the rendered Mermaid diagram as a PNG image to the clipboard. */
export async function copyMermaidPng(
  svg: string,
  appearance: ResolvedAppearance = readMermaidAppearance(),
): Promise<CopyMermaidPngResult> {
  if (!canCopyPngImage()) return "clipboard-failed";
  let renderFailed = false;
  const pngPromise = mermaidSvgToPngBlob(svg, webTokensForAppearance(appearance).card).then(
    (blob) => {
      if (!blob) {
        renderFailed = true;
        throw new Error("Failed to render diagram PNG");
      }
      return blob;
    },
  );
  try {
    // Pass a Promise<Blob> so ClipboardItem is created synchronously inside the click gesture.
    await navigator.clipboard.write([new ClipboardItem({ [PNG_MIME_TYPE]: pngPromise })]);
    return "copied";
  } catch {
    void bestEffort("render diagram PNG for clipboard", pngPromise);
    return renderFailed ? "render-failed" : "clipboard-failed";
  }
}

/** Renders the Mermaid SVG to a PNG and triggers a browser download. */
export async function downloadMermaidPng(
  svg: string,
  appearance: ResolvedAppearance = readMermaidAppearance(),
): Promise<boolean> {
  const blob = await mermaidSvgToPngBlob(svg, webTokensForAppearance(appearance).card);
  if (!blob) return false;
  try {
    downloadBlob(DIAGRAM_PNG_FILENAME, blob);
    return true;
  } catch {
    return false;
  }
}

function subscribeAppearance(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/**
 * The SVG for a diagram in the page's current theme. Undefined while it renders and null when it
 * cannot be drawn; the caller shows the code block in both cases, so the source is never lost.
 */
export function useMermaidSvg(source: string): string | null | undefined {
  const appearance = useSyncExternalStore<ResolvedAppearance>(
    subscribeAppearance,
    readMermaidAppearance,
    () => "dark",
  );
  const key = renderKey(source, appearance);
  const [result, setResult] = useState<{ key: string; svg: string | null }>();
  useEffect(() => {
    let current = true;
    renderMermaidSvg(source, appearance).then(
      (svg) => {
        if (current) setResult({ key, svg });
      },
      () => {
        if (current) setResult({ key, svg: null });
      },
    );
    return () => {
      current = false;
    };
  }, [source, appearance, key]);
  if (result?.key === key) return result.svg;
  return rendered.get(key);
}
