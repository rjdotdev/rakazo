import { describe, expect, it } from "vitest";
import { pageCommentBadge, pageCommentPick, pageCommentRects } from "./page-comment-messages.js";

const rect = { x: 1, y: 2, width: 30, height: 4 };
const anchor = { start: 10, end: 40, hash: "ab12cd34", component: "Text", occurrence: 0 };
const pick = { type: "rakazo-page:comment-pick", anchor, label: "Water", rect };

describe("what the page frame may report in comment mode", () => {
  it("passes a well-formed pick and rects", () => {
    expect(pageCommentPick(pick)).toEqual({ anchor, label: "Water", rect });
    expect(
      pageCommentRects({
        type: "rakazo-page:comment-rects",
        rects: { a: rect, b: null },
        accent: [10, 88, 171],
      }),
    ).toEqual({ rects: { a: rect, b: null }, accent: [10, 88, 171] });
    expect(pageCommentBadge({ type: "rakazo-page:comment-badge", id: "a" })).toBe("a");
  });

  it("takes an accent only as three channels, never as style text", () => {
    const rects = { type: "rakazo-page:comment-rects", rects: {} };
    expect(pageCommentRects({ ...rects, accent: "red;background:url(x)" })).toBeNull();
    expect(pageCommentBadge({ type: "rakazo-page:comment-badge", id: "" })).toBeNull();
  });

  it("refuses markup, extra fields, oversized labels and non-finite boxes", () => {
    expect(pageCommentPick({ ...pick, html: "<b>x</b>" })).toBeNull();
    expect(pageCommentPick({ ...pick, label: "x".repeat(500) })).toBeNull();
    expect(pageCommentPick({ ...pick, rect: { ...rect, width: Number.NaN } })).toBeNull();
    expect(pageCommentPick({ ...pick, anchor: { ...anchor, start: -1 } })).toBeNull();
    expect(
      pageCommentRects({
        type: "rakazo-page:comment-rects",
        rects: { a: { ...rect, height: -1 } },
      }),
    ).toBeNull();
  });
});
