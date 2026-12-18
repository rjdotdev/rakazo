import { describe, expect, it } from "vitest";
import { hoursSaved } from "./bot-analytics.js";

describe("hoursSaved", () => {
  it("is unknown until an estimate is set, never zero", () => {
    expect(hoursSaved(40, null)).toBeNull();
  });

  it("multiplies completed requests by the estimate and rounds to a tenth of an hour", () => {
    expect(hoursSaved(9, 12)).toBe(1.8);
    expect(hoursSaved(0, 12)).toBe(0);
    expect(hoursSaved(7, 5)).toBe(0.6);
  });
});
