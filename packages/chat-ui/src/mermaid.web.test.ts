// @vitest-environment jsdom

import { webTokensForAppearance } from "@rakazo/ui-tokens";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mermaid = {
  initialize: vi.fn(),
  parse: vi.fn(async () => true),
  render: vi.fn(async () => ({ svg: "<svg/>" })),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.resetAllMocks();
  mermaid.parse.mockResolvedValue(true);
  mermaid.render.mockResolvedValue({ svg: "<svg/>" });
  vi.doMock("mermaid", () => ({ default: mermaid }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("mermaid");
});

describe("Mermaid render timeout", () => {
  it.each(["parse", "render"] as const)(
    "times out a hung %s, advances the queue, and does not cache the timeout",
    async (stage) => {
      mermaid[stage].mockImplementationOnce(() => new Promise<never>(() => {}));
      const { renderMermaidSvg, MERMAID_RENDER_TIMEOUT_MS } = await import("./mermaid.web");
      const stuck = renderMermaidSvg("graph LR; A-->B", "dark");
      const next = renderMermaidSvg("graph LR; B-->C", "dark");
      await vi.advanceTimersByTimeAsync(MERMAID_RENDER_TIMEOUT_MS);
      await expect(stuck).resolves.toBeNull();
      await expect(next).resolves.toBe("<svg/>");
      await expect(renderMermaidSvg("graph LR; A-->B", "dark")).resolves.toBe("<svg/>");
    },
  );
});

describe("Mermaid PNG export", () => {
  const sampleSvg = '<svg width="100%" viewBox="0 0 120 40"><text>A -&gt; B</text></svg>';

  function installCanvasMocks(
    options: { imageFails?: boolean; nullContext?: boolean; nullBlob?: boolean } = {},
  ) {
    const fillRect = vi.fn();
    const drawImage = vi.fn();
    const scale = vi.fn();
    const context = {
      fillStyle: "",
      scale,
      fillRect,
      drawImage,
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => (options.nullContext ? null : context)),
      toBlob: vi.fn((callback: (blob: Blob | null) => void, type?: string) => {
        callback(options.nullBlob ? null : new Blob(["png-bytes"], { type: type ?? "image/png" }));
      }),
    };
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tagName: string) => {
      if (tagName === "canvas") return canvas as unknown as HTMLCanvasElement;
      return createElement(tagName);
    });
    const createObjectURL = vi.fn(() => "blob:mermaid-test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          if (options.imageFails) this.onerror?.();
          else this.onload?.();
        });
      }
    }
    vi.stubGlobal("Image", FakeImage);
    return { canvas, context, fillRect, drawImage, scale, createObjectURL, revokeObjectURL };
  }

  afterEach(() => {
    delete document.documentElement.dataset.theme;
    Reflect.deleteProperty(navigator, "clipboard");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rasterizes with theme-matched card background, 2x minimum DPI scaling, and revokes object URL", async () => {
    vi.stubGlobal("devicePixelRatio", 1);
    document.documentElement.dataset.theme = "light";
    const mocks = installCanvasMocks();
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");

    const blob = await mermaidSvgToPngBlob(sampleSvg);

    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe("image/png");
    expect(mocks.canvas.width).toBe((120 + 48) * 2);
    expect(mocks.canvas.height).toBe((40 + 48) * 2);
    expect(mocks.scale).toHaveBeenCalledWith(2, 2);
    expect(mocks.context.fillStyle).toBe(webTokensForAppearance("light").card);
    expect(mocks.fillRect).toHaveBeenCalledWith(0, 0, 168, 88);
    expect(mocks.drawImage).toHaveBeenCalledWith(expect.any(Object), 24, 24, 120, 40);
    expect(mocks.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");
  });

  it("uses higher devicePixelRatio and dark card background when set", async () => {
    vi.stubGlobal("devicePixelRatio", 3);
    document.documentElement.dataset.theme = "dark";
    const mocks = installCanvasMocks();
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");

    await mermaidSvgToPngBlob(sampleSvg);

    expect(mocks.canvas.width).toBe(168 * 3);
    expect(mocks.canvas.height).toBe(88 * 3);
    expect(mocks.context.fillStyle).toBe(webTokensForAppearance("dark").card);
  });

  it("revokes object URL and returns null when SVG image load, context, or toBlob fails", async () => {
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");

    expect(await mermaidSvgToPngBlob("<div>not svg</div>")).toBeNull();

    const loadFail = installCanvasMocks({ imageFails: true });
    expect(await mermaidSvgToPngBlob(sampleSvg)).toBeNull();
    expect(loadFail.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");

    vi.restoreAllMocks();
    const noCtx = installCanvasMocks({ nullContext: true });
    expect(await mermaidSvgToPngBlob(sampleSvg)).toBeNull();
    expect(noCtx.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");

    vi.restoreAllMocks();
    const noBlob = installCanvasMocks({ nullBlob: true });
    expect(await mermaidSvgToPngBlob(sampleSvg)).toBeNull();
    expect(noBlob.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");
  });

  it("copies PNG via ClipboardItem and degrades cleanly when unsupported", async () => {
    installCanvasMocks();
    const { canCopyPngImage, copyMermaidPng } = await import("./mermaid.web");

    expect(canCopyPngImage()).toBe(false);
    expect(await copyMermaidPng(sampleSvg)).toBe(false);

    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => {
      const png = await items[0]!.data["image/png"]!;
      expect(png.type).toBe("image/png");
    });
    class FakeClipboardItem {
      data: Record<string, Promise<Blob>>;
      constructor(data: Record<string, Promise<Blob>>) {
        this.data = data;
      }
      static supports(type: string) {
        return type === "image/png";
      }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });

    expect(canCopyPngImage()).toBe(true);
    expect(await copyMermaidPng(sampleSvg)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);

    write.mockRejectedValueOnce(new Error("denied"));
    expect(await copyMermaidPng(sampleSvg)).toBe(false);
  });

  it("triggers a diagram.png download and revokes the download object URL", async () => {
    const mocks = installCanvasMocks();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { downloadMermaidPng } = await import("./mermaid.web");

    expect(await downloadMermaidPng(sampleSvg)).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.instances[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("diagram.png");
    expect(anchor.href).toBe("blob:mermaid-test");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.revokeObjectURL).toHaveBeenCalledTimes(2);
  });
});
