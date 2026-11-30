// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { highlightQuotedText, QUOTE_HIGHLIGHT, QUOTE_HIGHLIGHT_MS } from "./quote-highlight";

class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

let row: HTMLDivElement;
let body: HTMLElement;
let registry: Map<string, FakeHighlight>;
let animate: ReturnType<typeof vi.fn>;
let cancel: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  registry = new Map();
  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("CSS", { highlights: registry, escape: (value: string) => value });
  cancel = vi.fn();
  animate = vi.fn(() => ({ cancel }));
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
  row = document.createElement("div");
  row.innerHTML =
    '<div data-quote-message-id="m1"><p>the <strong>launch</strong> moves to friday</p></div>';
  body = row.firstElementChild as HTMLElement;
  document.body.append(row);
});

afterEach(() => {
  row.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

const show = (quote = "launch moves", reducedMotion = false, id = "m1") =>
  highlightQuotedText(row, id, quote, { reducedMotion });

it("registers a highlight holding only the quoted passage", () => {
  expect(show()).toBeTypeOf("function");
  const highlight = registry.get(QUOTE_HIGHLIGHT);
  expect(highlight?.ranges).toHaveLength(1);
  expect(highlight?.ranges[0]?.toString()).toBe("launch moves");
  expect(body.hasAttribute("data-quote-jump")).toBe(true);
  expect(row.hasAttribute("data-quote-jump")).toBe(false);
  // The rendered text is left alone.
  expect(row.querySelector("mark, span")).toBeNull();
  expect(body.innerHTML).toBe("<p>the <strong>launch</strong> moves to friday</p>");
});

it("fades the passage in and out over the same time as the row flash", () => {
  show();
  expect(animate).toHaveBeenCalledOnce();
  const [frames, timing] = animate.mock.calls[0] as [
    Record<string, string>[],
    KeyframeEffectOptions,
  ];
  expect(frames.map((frame) => frame["--rk-quote-flash"])).toEqual(["0", "1", "0"]);
  expect(timing).toMatchObject({ duration: QUOTE_HIGHLIGHT_MS });
  expect(QUOTE_HIGHLIGHT_MS).toBe(1200);
});

it("holds one colour for the same time when the reader prefers less motion", () => {
  show("launch moves", true);
  const [frames, timing] = animate.mock.calls[0] as [
    Record<string, string>[],
    KeyframeEffectOptions,
  ];
  expect(new Set(frames.map((frame) => frame["--rk-quote-flash"]))).toEqual(new Set(["1"]));
  expect(timing).toMatchObject({ duration: QUOTE_HIGHLIGHT_MS });
});

it("clears itself when the time is up", () => {
  show();
  vi.advanceTimersByTime(QUOTE_HIGHLIGHT_MS - 1);
  expect(registry.has(QUOTE_HIGHLIGHT)).toBe(true);
  vi.advanceTimersByTime(1);
  expect(registry.has(QUOTE_HIGHLIGHT)).toBe(false);
  expect(body.hasAttribute("data-quote-jump")).toBe(false);
  expect(cancel).toHaveBeenCalledOnce();
});

it("clears when asked to, once, and does not remove a newer passage", () => {
  const first = show("launch moves");
  first?.();
  expect(registry.has(QUOTE_HIGHLIGHT)).toBe(false);
  expect(body.hasAttribute("data-quote-jump")).toBe(false);

  const second = show("friday");
  first?.();
  vi.advanceTimersByTime(QUOTE_HIGHLIGHT_MS);
  // The first one's timer was cancelled by its own clear, so only the second ended here.
  expect(registry.has(QUOTE_HIGHLIGHT)).toBe(false);
  second?.();
  expect(cancel).toHaveBeenCalledTimes(2);
});

it("paints nothing, and says so, when the passage is not in the message", () => {
  expect(show("moves to monday")).toBeNull();
  expect(show("launch", false, "other")).toBeNull();
  expect(registry.size).toBe(0);
  expect(body.hasAttribute("data-quote-jump")).toBe(false);
});

it("paints nothing when the browser has no highlight API", () => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  expect(show()).toBeNull();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal("Highlight", undefined);
  expect(show()).toBeNull();
  expect(registry.size).toBe(0);
  expect(body.hasAttribute("data-quote-jump")).toBe(false);
});

it("never throws, and leaves nothing behind, when painting fails", () => {
  animate.mockImplementation(() => {
    throw new Error("no animations here");
  });
  expect(show()).toBeNull();
  expect(registry.size).toBe(0);
  expect(body.hasAttribute("data-quote-jump")).toBe(false);
  vi.advanceTimersByTime(QUOTE_HIGHLIGHT_MS);
});

it("still paints when the element cannot animate", () => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  expect(show()).toBeTypeOf("function");
  expect(registry.has(QUOTE_HIGHLIGHT)).toBe(true);
});
