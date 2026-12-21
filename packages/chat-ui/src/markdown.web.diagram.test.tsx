// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMarkdown, defaultMarkdownCopy, MarkdownCopyProvider } from "./markdown.web";
import * as mermaidWeb from "./mermaid.web";

// jsdom cannot lay out SVG, so Mermaid itself is replaced. The browser spec draws real diagrams.
const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(async (source: string) => !source.includes("BROKEN")),
  render: vi.fn(async (_id: string, source: string) => ({
    svg: `<svg width="100%" viewBox="0 0 120 40"><text>${source}</text></svg>`,
  })),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

let container: HTMLDivElement;
let root: Root;
let sourceCount = 0;

/** A diagram no earlier test drew, so the render cache cannot answer for it. */
function freshDiagram() {
  sourceCount += 1;
  return `graph LR\n  A${sourceCount} --> B${sourceCount}`;
}

async function render(markdown: string, streaming = false) {
  await act(async () => {
    root.render(<ChatMarkdown streaming={streaming}>{markdown}</ChatMarkdown>);
  });
  // Mermaid loads and draws asynchronously.
  await act(async () => {
    await flush();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  vi.useRealTimers();
  container.remove();
  delete document.documentElement.dataset.theme;
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("web markdown diagrams", () => {
  it("draws a mermaid fence as an image where the code block was", async () => {
    const source = freshDiagram();
    await render(`Before\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nAfter`);

    const figure = container.querySelector('[data-testid="chat-diagram"]');
    const image = figure?.querySelector("img");
    expect(image?.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(image?.getAttribute("width")).toBe("120");
    expect(image?.getAttribute("alt")).toBe("Diagram");
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toMatch(/Before[\s\S]*After/);
    expect(mermaid.render).toHaveBeenCalledWith(expect.stringMatching(/^rk-mermaid-/), source);
  });

  it("draws a diagram repeated in one message once", async () => {
    const fence = `\`\`\`mermaid\n${freshDiagram()}\n\`\`\``;
    await render(`${fence}\n\n${fence}`);
    expect(container.querySelectorAll('[data-testid="chat-diagram"] img')).toHaveLength(2);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it("configures Mermaid strictly, in the page's theme", async () => {
    document.documentElement.dataset.theme = "light";
    await render(`\`\`\`mermaid\n${freshDiagram()}\n\`\`\``);
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: "strict", htmlLabels: false, darkMode: false }),
    );
  });

  it("keeps the code block when Mermaid cannot parse the source", async () => {
    await render("```mermaid\ngraph LR\n  BROKEN -->\n```");
    expect(container.querySelector('[data-testid="chat-diagram"]')).toBeNull();
    expect(container.querySelector("pre")?.textContent).toContain("BROKEN -->");
    expect(mermaid.render).not.toHaveBeenCalled();
  });

  it("keeps the code block when Mermaid fails to load or draw", async () => {
    mermaid.render.mockRejectedValueOnce(new Error("layout failed"));
    await render(`\`\`\`mermaid\n${freshDiagram()}\n\`\`\``);
    expect(container.querySelector('[data-testid="chat-diagram"]')).toBeNull();
    expect(container.querySelector("pre")?.textContent).toContain("graph LR");
  });

  it("shows a fence still being streamed as code, and draws it once it closes", async () => {
    const source = freshDiagram();
    await render(`Drafting\n\n\`\`\`mermaid\n${source}`, true);
    expect(container.querySelector('[data-testid="chat-diagram"]')).toBeNull();
    expect(container.querySelector("pre")?.textContent).toContain(source);
    expect(mermaid.parse).not.toHaveBeenCalled();

    await render(`Drafting\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nmore`, true);
    expect(container.querySelector('[data-testid="chat-diagram"] img')).not.toBeNull();
  });

  it.each([
    ["blockquote", "> ", "> "],
    ["nested blockquote", "> > ", "> > "],
    ["tight nested blockquote", ">> ", ">> "],
    ["list", "- ", "  "],
    ["quoted list", "> - ", ">   "],
  ])("waits for a streaming fence inside a %s to close", async (_name, first, rest) => {
    const source = freshDiagram();
    const open = `${first}\`\`\`mermaid\n${source
      .split("\n")
      .map((line) => rest + line)
      .join("\n")}`;
    await render(open, true);
    expect(container.querySelector("pre")?.textContent).toContain(source);
    expect(mermaid.parse).not.toHaveBeenCalled();

    await render(`${open}\n${rest}\`\`\`\n\nMore`, true);
    expect(container.querySelector('[data-testid="chat-diagram"] img')).not.toBeNull();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it("checks a long quoted last line of a streaming fence quickly", async () => {
    // A backtracking check never finishes on this line, so the test's own timeout catches it.
    await render(`\`\`\`mermaid\n${freshDiagram()}\n${"\t>".repeat(100)}x`, true);
    expect(mermaid.parse).not.toHaveBeenCalled();
  });

  it("leaves other fences and empty mermaid fences as code", async () => {
    await render("```ts\nconst a = 1;\n```\n\n```mermaid\n\n```");
    expect(container.querySelectorAll("pre")).toHaveLength(2);
    expect(mermaid.parse).not.toHaveBeenCalled();
  });

  it("redraws in the new palette when the theme changes", async () => {
    await render(`\`\`\`mermaid\n${freshDiagram()}\n\`\`\``);
    expect(mermaid.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ darkMode: true }),
    );
    await act(async () => {
      document.documentElement.dataset.theme = "light";
      await flush();
    });
    await act(async () => {
      await flush();
    });
    expect(mermaid.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ darkMode: false }),
    );
    expect(container.querySelector('[data-testid="chat-diagram"] img')).not.toBeNull();
  });

  it("hides Copy image when ClipboardItem PNG write is unsupported and keeps Download PNG", async () => {
    Reflect.deleteProperty(navigator, "clipboard");
    await render(`\`\`\`mermaid\n${freshDiagram()}\n\`\`\``);

    expect(container.querySelector('button[aria-label="Copy image"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Download PNG"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Copy diagram source"]')).not.toBeNull();
  });

  it("copies PNG, downloads PNG, honors custom labels, and recovers from failures", async () => {
    vi.spyOn(mermaidWeb, "canCopyPngImage").mockReturnValue(true);
    const copySpy = vi.spyOn(mermaidWeb, "copyMermaidPng");
    const downloadSpy = vi.spyOn(mermaidWeb, "downloadMermaidPng");

    await act(async () => {
      root.render(
        <MarkdownCopyProvider
          copy={{
            ...defaultMarkdownCopy,
            copyDiagramImage: "Copiar imagen",
            copyDiagramImageFailed: "No se pudo copiar",
            downloadDiagramPng: "Descargar PNG",
            diagramPngFailed: "No se pudo exportar",
          }}
        >
          <ChatMarkdown>{`\`\`\`mermaid\n${freshDiagram()}\n\`\`\``}</ChatMarkdown>
        </MarkdownCopyProvider>,
      );
    });
    await act(async () => await flush());

    const copyBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copiar imagen"]',
    )!;
    const downloadBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Descargar PNG"]',
    )!;
    expect(copyBtn).not.toBeNull();
    expect(downloadBtn).not.toBeNull();
    expect(container.querySelector('button[aria-label="Copy diagram source"]')).not.toBeNull();

    copySpy.mockResolvedValueOnce("clipboard-failed");
    await act(async () => {
      copyBtn.click();
      await flush();
    });
    expect(copyBtn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("No se pudo copiar");

    copySpy.mockResolvedValueOnce("render-failed");
    await act(async () => {
      copyBtn.click();
      await flush();
    });
    expect(copyBtn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("No se pudo exportar");

    downloadSpy.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      downloadBtn.click();
      await flush();
    });
    expect(downloadBtn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("No se pudo exportar");

    downloadSpy.mockResolvedValueOnce(false);
    await act(async () => {
      downloadBtn.click();
      await flush();
    });
    expect(downloadBtn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("No se pudo exportar");

    downloadSpy.mockResolvedValueOnce(true);
    await act(async () => {
      downloadBtn.click();
      await flush();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    copySpy.mockResolvedValueOnce("copied");
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(copyBtn.getAttribute("aria-label")).toBe("Copied");
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(copyBtn.getAttribute("aria-label")).toBe("Copiar imagen");
  });
});
