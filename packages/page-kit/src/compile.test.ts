import { afterEach, describe, expect, it } from "vitest";
import {
  declaredSources,
  pageLiveBindings,
  pageViewerCode,
  pageWidget,
  replaceSourceData,
  widgetValues,
} from "./compile.js";

/** Runs viewer code the way the runtime's factory does, with only `exports` and `require`. */
function run(code: string) {
  const exports: { default?: () => unknown } = {};
  new Function("exports", "require", "React", code)(exports, () => ({}), {
    createElement: (type: unknown, props: unknown) => ({ type, props }),
  });
  return exports;
}

const sources = (globalThis as { __rakazoPageSources?: unknown }).__rakazoPageSources;
afterEach(() => {
  (globalThis as { __rakazoPageSources?: unknown }).__rakazoPageSources = sources;
});

describe("pageViewerCode", () => {
  it("declares the page's sources before it runs, keeping its line numbers and strict mode", () => {
    const code = pageViewerCode(
      '/* page-sources\n{"sales":{"rows":[1,2]}}\n*/\nexport default function App() {\n  undeclared = 1;\n}\n',
    );
    const exports = run(code);
    expect((globalThis as { __rakazoPageSources?: unknown }).__rakazoPageSources).toEqual({
      sales: { rows: [1, 2] },
    });
    // Strict like the source's own module code: the stray assignment throws, from line 5.
    expect(() => exports.default!()).toThrow(ReferenceError);
    expect(code.split("\n")[4]).toContain("undeclared = 1");
  });

  it("reads live bindings from the stored source and leaves only the interval to the viewer", () => {
    const source =
      '/* page-sources\n{"a":{"snapshot":1,"live":{"tool":"x.read","args":{"k":1},"refreshSeconds":60}},"b":{"snapshot":2}}\n*/\nexport default 1;';
    expect(pageLiveBindings(source)).toEqual({
      a: { tool: "x.read", args: { k: 1 }, refreshSeconds: 60 },
    });
    expect(pageLiveBindings("export default 1;")).toEqual({});
    run(pageViewerCode(source));
    expect((globalThis as { __rakazoPageSources?: unknown }).__rakazoPageSources).toEqual({
      a: { snapshot: 1, live: { refreshSeconds: 60 } },
      b: { snapshot: 2 },
    });
  });

  it("turns a page it cannot run into code that throws the reason", () => {
    const badSources = pageViewerCode("/* page-sources\n{oops}\n*/\nexport default 1;");
    const badSyntax = pageViewerCode("export default function App( {");
    expect(() => run(badSources)).toThrow(
      "The page-sources comment at the top of the page is not valid JSON.",
    );
    expect(() => run(badSyntax)).toThrow(/Unexpected token/);
  });
});

describe("page widgets", () => {
  const sales = {
    snapshot: { rows: [{ total: 0, note: "internal" }] },
    widget: {
      layout: "metrics",
      fields: [
        { label: "Month", path: ["rows", "0", "total"] },
        { label: "Missing", path: ["constructor"] },
        { label: "Object", path: ["rows", "0"] },
      ],
    },
    live: { tool: "read_sales", args: { region: "north" } },
  };
  const declare = (sources: object) => `/* page-sources\n${JSON.stringify(sources)}\n*/`;
  it("uses the same bounded projection for a saved snapshot and a fresh reading", () => {
    const source = declare({ sales });
    const widget = pageWidget(source)!;
    expect(widgetValues(widget, widget.snapshot).map((item) => item.value)).toEqual([
      "0",
      "—",
      "—",
    ]);
    expect(widgetValues(widget, { rows: [{ total: 43 }] })[0]).toEqual({
      label: "Month",
      value: "43",
    });
    expect(declaredSources(source)).not.toContain("north");
    expect(declaredSources(source)).not.toContain("read_sales");
  });
  it("rejects ambiguous widget definitions before saving the page", () => {
    expect(() => declaredSources(declare({ sales, another: sales }))).toThrow(/Only one/);
  });
});

describe("replaceSourceData", () => {
  const layout = 'export default function App() {\n  return <Page title="Sales" />;\n}\n';
  const page = (sources: object) => `/* page-sources\n${JSON.stringify(sources)}\n*/\n${layout}`;

  it("swaps a source's snapshot and keeps its live binding, other sources and the layout", () => {
    const live = { tool: "x.read", args: { k: 1 }, refreshSeconds: 60 };
    const next = replaceSourceData(
      page({ sales: { snapshot: { rows: [1] }, live }, other: { snapshot: 2 } }),
      { sales: { rows: [1, 2, 3] } },
    );
    expect(next.endsWith(layout)).toBe(true);
    expect(pageLiveBindings(next)).toEqual({ sales: live });
    expect(next).toContain('"snapshot":{"rows":[1,2,3]}');
    expect(next).toContain('"other":{"snapshot":2}');
  });

  it("keeps each source's asOf and survives comment terminators in values", () => {
    const next = replaceSourceData(
      page({ sales: { snapshot: 1, asOf: "2026-01-02" }, files: { value: "a" } }),
      { files: "**/*.ts" },
    );
    expect(next.endsWith(layout)).toBe(true);
    expect(declaredSources(next)).toContain('"value":"**/*.ts"');
    expect(declaredSources(next)).toContain('"asOf":"2026-01-02"');
  });

  it("leaves no competing alias behind, so null clears the data for pages and widgets", () => {
    const widget = { layout: "metrics", fields: [{ label: "Sales", path: ["total"] }] };
    const next = replaceSourceData(
      page({ sales: { value: 120, snapshot: 100, widget }, other: { snapshot: 5, value: 6 } }),
      { sales: null, other: null },
    );
    expect(declaredSources(next)).not.toContain("100");
    expect(declaredSources(next)).not.toContain("120");
    expect(declaredSources(next)).not.toContain("snapshot");
    expect(pageWidget(next)?.snapshot ?? null).toBeNull();
  });

  it("refuses a source the page does not declare, or a page with no sources", () => {
    expect(() => replaceSourceData(page({ sales: { snapshot: 1 } }), { nope: 1 })).toThrow(
      /no snapshot or value/,
    );
    expect(() => replaceSourceData(layout, { sales: 1 })).toThrow(/no data sources/);
  });
});
