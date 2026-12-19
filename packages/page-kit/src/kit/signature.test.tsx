// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Clock, Countdown, countdownParts } from "./live-time.js";
import { Gauge, Statement, Timeline } from "./signature.js";

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe("Statement", () => {
  it("sets the sentence and the figure above it, and draws nothing without either", () => {
    const out = html(
      createElement(Statement, { figure: "$4,210", tone: "success" }, "Under budget by **$390**."),
    );
    expect(out).toContain("$4,210");
    expect(out).toContain("<strong>$390</strong>");
    expect(out).toContain("rk-tone-success");
    expect(html(createElement(Statement, {}))).toBe("");
  });
});

describe("Gauge", () => {
  const meter = (props: Record<string, unknown>) =>
    html(createElement(Gauge, { label: "Storage", ...props }));

  it("is a meter holding the share of its maximum, and prints the figure it shows", () => {
    const out = meter({ value: 42, max: 168, display: "42 of 168 GB" });
    expect(out).toContain('role="meter"');
    expect(out).toContain('aria-valuenow="42"');
    expect(out).toContain('aria-valuemax="168"');
    expect(out).toContain("42 of 168 GB");
    expect(out).toContain('stroke-dasharray="25 75"');
  });

  it("keeps a value past either end inside the ring", () => {
    expect(meter({ value: 250 })).toContain('stroke-dasharray="100 0"');
    expect(meter({ value: -5 })).toContain('stroke-dasharray="0 100"');
    expect(meter({ value: "x" })).toContain('stroke-dasharray="0 100"');
  });
});

describe("Timeline", () => {
  const items = [
    { label: "Design", start: "2026-01-05", end: "2026-01-19" },
    { label: "Launch", start: "2026-02-02" },
  ];

  it("places each bar and milestone by its dates and marks today", () => {
    const out = html(createElement(Timeline, { items, today: "2026-01-12" }));
    expect(out).toContain("Design");
    expect(out).toContain("Launch");
    expect(out).toContain("--rk-from:0%");
    expect(out).toContain("--rk-to:50%");
    expect(out).toContain('data-milestone="true"');
    expect(out).toContain("--rk-today:25%");
  });

  it("skips what it cannot place instead of drawing it wrong", () => {
    const out = html(
      createElement(Timeline, {
        items: [
          { label: "Ok", start: "2026-01-05" },
          { label: "Bad", start: "soon" },
          ...(JSON.parse("[null, 7]") as []),
        ],
      }),
    );
    expect(out).toContain("Ok");
    expect(out).not.toContain("Bad");
    expect(html(createElement(Timeline, { items: [] }))).toBe("");
  });
});

describe("countdownParts", () => {
  it("splits the time left, and holds at zero once it has passed", () => {
    expect(countdownParts(Date.UTC(2026, 0, 3, 4, 5, 6), Date.UTC(2026, 0, 1))).toEqual({
      days: 2,
      hours: 4,
      minutes: 5,
      seconds: 6,
    });
    expect(countdownParts(1000, 5000)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });
});

describe("Countdown", () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
    host = document.createElement("div");
    document.body.append(host);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => {
    vi.useRealTimers();
    host.remove();
  });

  it("ticks each second and shows the done text once the moment arrives", () => {
    const root = createRoot(host);
    act(() =>
      root.render(createElement(Countdown, { to: "2026-01-01T00:00:03Z", done: "Doors open" })),
    );
    expect(host.textContent).toContain("3");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(host.textContent).toContain("2");
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(host.textContent).toContain("Doors open");
    act(() => root.unmount());
  });

  it("draws nothing for a moment it cannot read", () => {
    expect(html(createElement(Countdown, { to: "someday" }))).toBe("");
  });

  it("shows a clock in the named zone, and in the reader's own when the zone is wrong", () => {
    const root = createRoot(host);
    act(() => root.render(createElement(Clock, { zone: "Asia/Tokyo", label: "Tokyo" })));
    expect(host.textContent).toContain("9:00");
    expect(host.textContent).toContain("Tokyo");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(host.textContent).toContain("9:01");
    act(() => root.render(createElement(Clock, { zone: "Not/AZone" })));
    expect(host.textContent).toMatch(/\d:\d\d/);
    act(() => root.unmount());
  });
});
