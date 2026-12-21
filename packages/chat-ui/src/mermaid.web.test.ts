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

  function installMocks(
    opts: { imageFails?: boolean; nullCtx?: boolean; throwDraw?: boolean; nullBlob?: boolean } = {},
  ) {
    const ctx = {
      fillStyle: "",
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(() => {
        if (opts.throwDraw) throw new Error("draw failed");
      }),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => (opts.nullCtx ? null : ctx)),
      toBlob: vi.fn((cb: (blob: Blob | null) => void, type?: string) =>
        cb(opts.nullBlob ? null : new Blob(["png"], { type: type ?? "image/png" })),
      ),
    };
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) =>
      tag === "canvas" ? (canvas as unknown as HTMLCanvasElement) : createElement(tag),
    );
    const createObjectURL = vi.fn(() => "blob:mermaid-test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => (opts.imageFails ? this.onerror?.() : this.onload?.()));
        }
      },
    );
    return { canvas, ctx, createObjectURL, revokeObjectURL };
  }

  afterEach(() => {
    delete document.documentElement.dataset.theme;
    Reflect.deleteProperty(navigator, "clipboard");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rasterizes with theme card background and respects DPR minimum", async () => {
    vi.stubGlobal("devicePixelRatio", 1);
    document.documentElement.dataset.theme = "light";
    const m = installMocks();
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");
    const blob = await mermaidSvgToPngBlob(sampleSvg);
    expect(blob?.type).toBe("image/png");
    expect([m.canvas.width, m.canvas.height]).toEqual([336, 176]);
    expect(m.ctx.scale).toHaveBeenCalledWith(2, 2);
    expect(m.ctx.fillStyle).toBe(webTokensForAppearance("light").card);
    expect(m.ctx.fillRect).toHaveBeenCalledWith(0, 0, 168, 88);
    expect(m.ctx.drawImage).toHaveBeenCalledWith(expect.any(Object), 24, 24, 120, 40);
    expect(m.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");

    vi.restoreAllMocks();
    vi.stubGlobal("devicePixelRatio", 3);
    document.documentElement.dataset.theme = "dark";
    const dark = installMocks();
    await mermaidSvgToPngBlob(sampleSvg);
    expect([dark.canvas.width, dark.canvas.height]).toEqual([504, 264]);
    expect(dark.ctx.fillStyle).toBe(webTokensForAppearance("dark").card);
  });

  it("caps large drawings by side/area and skips allocation when scaled size collapses", async () => {
    vi.stubGlobal("devicePixelRatio", 3);
    const m = installMocks();
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");

    const blob = await mermaidSvgToPngBlob('<svg viewBox="0 0 5000 5000"><g/></svg>');
    expect(blob).toBeInstanceOf(Blob);
    expect(m.canvas.width).toBeLessThanOrEqual(8_192);
    expect(m.canvas.height).toBeLessThanOrEqual(8_192);
    expect(m.canvas.width * m.canvas.height).toBeLessThanOrEqual(16_777_216);

    m.createObjectURL.mockClear();
    m.canvas.getContext.mockClear();
    expect(await mermaidSvgToPngBlob('<svg viewBox="0 0 1000000 10"><g/></svg>')).toBeNull();
    expect(m.createObjectURL).not.toHaveBeenCalled();
    expect(m.canvas.getContext).not.toHaveBeenCalled();
  });

  it("returns null and revokes object URL on invalid SVG, load, context, draw, or blob failure", async () => {
    const { mermaidSvgToPngBlob } = await import("./mermaid.web");
    expect(await mermaidSvgToPngBlob("<div>not svg</div>")).toBeNull();
    for (const opts of [
      { imageFails: true },
      { nullCtx: true },
      { throwDraw: true },
      { nullBlob: true },
    ]) {
      vi.restoreAllMocks();
      const m = installMocks(opts);
      expect(await mermaidSvgToPngBlob(sampleSvg)).toBeNull();
      expect(m.revokeObjectURL).toHaveBeenCalledWith("blob:mermaid-test");
    }
  });

  it("writes ClipboardItem synchronously in the click gesture and reports failure kinds", async () => {
    installMocks();
    const { canCopyPngImage, copyMermaidPng } = await import("./mermaid.web");
    expect(canCopyPngImage()).toBe(false);
    expect(await copyMermaidPng(sampleSvg)).toBe("clipboard-failed");

    let settledBeforeWrite = false;
    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => {
      let resolved = false;
      const png = items[0]!.data["image/png"]!;
      void png.then(
        () => {
          resolved = true;
        },
        () => undefined,
      );
      settledBeforeWrite = resolved;
      expect((await png).type).toBe("image/png");
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        data: Record<string, Promise<Blob>>;
        constructor(data: Record<string, Promise<Blob>>) {
          this.data = data;
        }
        static supports(type: string) {
          return type === "image/png";
        }
      },
    );
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });

    expect(canCopyPngImage()).toBe(true);
    expect(await copyMermaidPng(sampleSvg)).toBe("copied");
    expect(settledBeforeWrite).toBe(false);

    write.mockRejectedValueOnce(new Error("denied"));
    expect(await copyMermaidPng(sampleSvg)).toBe("clipboard-failed");

    vi.restoreAllMocks();
    installMocks({ nullBlob: true });
    expect(await copyMermaidPng(sampleSvg)).toBe("render-failed");
  });

  it("downloads diagram.png and revokes object URL on delay or click failure", async () => {
    const m = installMocks();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { downloadMermaidPng } = await import("./mermaid.web");

    expect(await downloadMermaidPng(sampleSvg)).toBe(true);
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe("diagram.png");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(m.revokeObjectURL).toHaveBeenCalledTimes(2);

    click.mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(await downloadMermaidPng(sampleSvg)).toBe(false);
    expect(m.revokeObjectURL).toHaveBeenCalledTimes(4);
  });
});
