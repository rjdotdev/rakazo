import { describe, expect, it } from "vitest";
import { resultLink } from "./page-actions.js";

describe("resultLink", () => {
  it("finds the https address a tool's result names, at the top or in its structured content", () => {
    expect(resultLink({ id: 4, html_url: "https://sheets.example/d/4" })).toBe(
      "https://sheets.example/d/4",
    );
    expect(resultLink({ structuredContent: { url: "https://cal.example/e/9" } })).toBe(
      "https://cal.example/e/9",
    );
  });

  it("offers nothing for other schemes, oversized values or results without one", () => {
    expect(resultLink({ url: "javascript:alert(1)" })).toBeUndefined();
    expect(resultLink({ url: "http://plain.example" })).toBeUndefined();
    expect(resultLink({ url: `https://x.example/${"a".repeat(2100)}` })).toBeUndefined();
    expect(resultLink("done")).toBeUndefined();
    expect(resultLink(null)).toBeUndefined();
  });
});
