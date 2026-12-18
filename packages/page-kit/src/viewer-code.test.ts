import { expect, it } from "vitest";
import { pageViewerCode } from "./compile.js";
import { splitViewerCode } from "./viewer-code.js";

// The note holds the mark itself, as JSON escapes allow inside a comment.
const page = (total: number, title = "T") =>
  `/* page-sources\n{"sales":{"value":{"total":${total},"note":"\\n/*rk-data*\\/x;"}}}\n*/\nexport default function P(){ return <Page title="${title}" /> }`;

it("splits the layout from the data block, whatever the data says", () => {
  const first = splitViewerCode(pageViewerCode(page(1)));
  const second = splitViewerCode(pageViewerCode(page(2)));
  expect(first.layout).not.toContain("throw new Error");
  expect(first.layout).toBe(second.layout);
  expect(first.data).toEqual({ sales: { value: { total: 1, note: "\n/*rk-data*/x;" } } });
  expect(second.data).toMatchObject({ sales: { value: { total: 2 } } });
});

it("tells a layout change by its layout, and finds no data block in older code", () => {
  expect(splitViewerCode(pageViewerCode(page(1, "A"))).layout).not.toBe(
    splitViewerCode(pageViewerCode(page(1, "B"))).layout,
  );
  const older = `"use strict";globalThis.__rakazoPageSources={"a":1};exports.default=()=>null;`;
  expect(splitViewerCode(older)).toEqual({ layout: older });
  expect(splitViewerCode(pageViewerCode("export default () => null")).data).toBeUndefined();
});

it("keeps the layout when a longer data block moves the page's text in the source", () => {
  const body = 'export default function P(){ return <Page title="T"><Text>Hi</Text></Page> }';
  const short = `/* page-sources\n{"a":{"value":1}}\n*/\n${body}`;
  const long = `/* page-sources\n{\n  "a": {\n    "value": 123456789\n  }\n}\n*/\n${body}`;
  const first = splitViewerCode(pageViewerCode(short));
  const second = splitViewerCode(pageViewerCode(long));
  expect(first.layout).toContain("data-rk");
  expect(first.layout).toBe(second.layout);
});
