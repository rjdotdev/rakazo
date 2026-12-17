import { expect, it } from "vitest";
import { dataOnlyProblem } from "./data-only.js";

const page = (sources: string, body = "export default function P(){ return <Page title=\"T\" /> }") =>
  `/* page-sources\n${sources}\n*/\n${body}`;
const base = page(
  JSON.stringify({
    sales: { value: { total: 10 }, asOf: "2026-01-01T00:00:00Z", live: { tool: "T", args: {} } },
    plain: [1, 2],
  }),
);

it("accepts new values, readings and plain data", () => {
  const next = page(
    JSON.stringify({
      sales: { value: { total: 12 }, asOf: "2026-01-02T00:00:00Z", live: { tool: "T", args: {} } },
      plain: [3],
    }),
  );
  expect(dataOnlyProblem(base, next)).toBeUndefined();
});

it("refuses a change to the layout outside the data block", () => {
  const next = base.replace('title="T"', 'title="Other"');
  expect(dataOnlyProblem(base, next)).toMatch(/layout/);
});

it("refuses a change to what a source reads or how it is shown", () => {
  const tool = base.replace('"tool":"T"', '"tool":"Other"');
  expect(dataOnlyProblem(base, tool)).toMatch(/sales/);
  const widget = base.replace('"plain"', '"extra":1,"plain"');
  expect(dataOnlyProblem(base, widget)).toMatch(/sources/);
});

it("refuses a page with no data block, or one that gains or loses it", () => {
  const bare = "export default function P(){ return null }";
  expect(dataOnlyProblem(bare, bare)).toMatch(/no data block/);
  expect(dataOnlyProblem(base, bare)).toMatch(/data block/);
});
