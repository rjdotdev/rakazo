import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
