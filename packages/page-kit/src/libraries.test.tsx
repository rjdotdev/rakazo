// @vitest-environment jsdom
import { pageLibraries } from "@rakazo/core/page-viewer";
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { checkPageSource } from "./validate.js";

const page = `import * as d3 from "d3";
export default function App() {
  const x = d3.scaleLinear().domain([0, 10]).range([0, 100]);
  return <Page title="Scale"><Text>{x(5)} of 100</Text></Page>;
}
`;

function runInlineScripts() {
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) new Function(node.text)();
    append(...nodes);
  });
}

async function mountPage(code: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runInlineScripts();
  document.body.innerHTML = '<div id="root"></div>';
  await import("./runtime.js");
  const mount = (window as unknown as { RakazoPage: { mount: (boot: object) => void } }).RakazoPage;
  await act(async () => {
    mount.mount({ code, theme: "light", errorTitle: "Broken" });
    await flush();
  });
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__rakazoLib_d3;
  vi.restoreAllMocks();
});

it("lets a page import a library the host added, and names the libraries only for pages that do", async () => {
  const checked = checkPageSource(page);
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  expect(pageLibraries(checked.code)).toEqual(["d3"]);
  const plain = checkPageSource('export default () => <Page title="t"><Text>hi</Text></Page>;');
  if (!plain.ok) throw new Error(plain.errors.join("\n"));
  expect(pageLibraries(plain.code)).toEqual([]);

  (window as unknown as Record<string, unknown>).__rakazoLib_d3 = {
    scaleLinear: () => {
      const scale = (n: number) => n * 10;
      scale.domain = () => scale;
      scale.range = () => scale;
      return scale;
    },
  };
  await mountPage(checked.code);
  expect(document.querySelector(".rk-text")?.textContent).toBe("50 of 100");
});

it("names a display face only for a page that picks one as a literal", () => {
  const branded = checkPageSource(
    'export default () => <Page title="t" accent="#c2410c" font="serif"><Text>hi</Text></Page>;',
  );
  if (!branded.ok) throw new Error(branded.errors.join("\n"));
  expect(pageLibraries(branded.code)).toEqual(["font-serif"]);
  const other = checkPageSource(
    'export default () => <Page title="t"><Text>the font: "mono" is a word</Text></Page>;',
  );
  if (!other.ok) throw new Error(other.errors.join("\n"));
  expect(pageLibraries(other.code)).toEqual([]);
  const quoted = checkPageSource(
    `export default () => <Page title="t"><Text>{'font: "mono"'}</Text></Page>;`,
  );
  if (!quoted.ok) throw new Error(quoted.errors.join("\n"));
  expect(pageLibraries(quoted.code)).toEqual([]);
});

it("shows the error page, not a blank one, where the host cannot load the library", async () => {
  const checked = checkPageSource(page);
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  await mountPage(checked.code);
  expect(document.body.textContent).toContain("Broken");
});

it("refuses an import of any other module", () => {
  const checked = checkPageSource(
    'import _ from "lodash";\nexport default () => <Page title="t" />;',
  );
  expect(checked.ok).toBe(false);
});
