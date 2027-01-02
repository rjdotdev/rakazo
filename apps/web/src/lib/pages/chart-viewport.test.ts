import { describe, expect, it } from "vitest";
import { chartViewport } from "./chart-viewport.js";

describe("chartViewport", () => {
  it.each([
    [390, 701],
    [901, 701],
    [10_000, 2_000],
  ])("fits the expanded chart inside a %i by %i viewport in whole pixels", (width, height) => {
    const chart = chartViewport(width, height);
    expect(chart.width).toBeGreaterThan(0);
    expect(chart.width).toBeLessThan(width);
    expect(chart.height).toBeGreaterThan(0);
    expect(chart.height).toBeLessThan(height);
    expect(Number.isInteger(chart.width)).toBe(true);
    expect(Number.isInteger(chart.height)).toBe(true);
  });

  it("stops widening the chart on a very wide viewport", () => {
    expect(chartViewport(20_000, 2_000)).toEqual(chartViewport(10_000, 2_000));
  });
});
