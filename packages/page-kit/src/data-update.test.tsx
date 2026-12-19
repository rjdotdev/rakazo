// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { pageViewerCode } from "./compile.js";

const source = (stock: number, heading = "Stock") => `/* page-sources
{"stock":{"value":{"count":${stock}},"asOf":"2026-01-0${stock % 9}T00:00:00Z"}}
*/
export default function App() {
  const stock = useSource("stock");
  const [taps, setTaps] = useState(0);
  const picture = useMemo(() => <Image src="image:stock" alt="Stock" />, []);
  return (
    <Page title="${heading}">
      {picture}
      <Text>{stock.value.count} in stock</Text>
      <Button label="Tap" onClick={() => setTaps(taps + 1)} />
      <Text>{taps} taps</Text>
    </Page>
  );
}
`;

function runInlineScripts() {
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) new Function(node.text)();
    append(...nodes);
  });
}

const fromHost = (data: object) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
    await flush();
  });

it("draws a data-only version into the running page, and keeps what the reader did", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runInlineScripts();
  document.body.innerHTML = '<div id="root"></div>';
  await import("./runtime.js");
  const mount = (window as unknown as { RakazoPage: { mount: (boot: object) => void } }).RakazoPage;
  await act(async () => {
    mount.mount({ code: pageViewerCode(source(4)), theme: "light", errorTitle: "Broken" });
    await flush();
  });
  const texts = () => [...document.querySelectorAll(".rk-text")].map((node) => node.textContent);
  await act(async () => {
    document.querySelector<HTMLButtonElement>("button.rk-button")!.click();
    await flush();
  });
  expect(texts()).toEqual(["4 in stock", "1 taps"]);

  // Only the figure changes: the page is not redrawn, so the tap count stays.
  const root = document.querySelector("main");
  await fromHost({ type: "rakazo-page:swap", code: pageViewerCode(source(7)), images: {} });
  expect(texts()).toEqual(["7 in stock", "1 taps"]);
  expect(document.querySelector("main")).toBe(root);

  // A change to the layout redraws the page as before.
  await fromHost({
    type: "rakazo-page:swap",
    code: pageViewerCode(source(7, "Warehouse")),
    images: {},
  });
  expect(document.title).toBe("Warehouse");

  const src = "data:image/png;base64,AAAA";
  await act(async () => document.querySelector<HTMLButtonElement>("button.rk-button")!.click());
  await fromHost({
    type: "rakazo-page:swap",
    code: pageViewerCode(source(7, "Warehouse")),
    images: { stock: src },
  });
  expect(document.querySelector("img")?.getAttribute("src")).toBe(src);
  expect(texts()).toEqual(["7 in stock", "1 taps"]);

  const formatted = source(8).replace("stock.value.count", "stock.value.count.toFixed()");
  await fromHost({
    type: "rakazo-page:swap",
    code: pageViewerCode(formatted.replace('"count":8', '"count":null')),
    images: {},
  });
  expect(document.querySelector(".rk-error-title")?.textContent).toBe("Broken");
  await fromHost({
    type: "rakazo-page:swap",
    code: pageViewerCode(formatted),
    images: { stock: src },
  });
  expect(texts()).toEqual(["8 in stock", "0 taps"]);
  expect(document.querySelector("img")?.getAttribute("src")).toBe(src);
});
