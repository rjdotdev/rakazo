import { expect, it } from "vitest";
import { pageElements, resolveAnchor, sourceHash, stampElements } from "./anchors.js";
import { compilePageSource } from "./compile.js";

const SOURCE = `export default function App() {
  return (
    <Page title="Budget">
      <Section title="Spending">
        <Metrics items={[{ label: "Rent", value: "$1,200" }]} />
        <Callout icon={<Icon name="info" />}>Rent is due on the first.</Callout>
      </Section>
      <>
        <Text>Closing note</Text>
      </>
    </Page>
  );
}
`;

it("finds every element with the range it covers", () => {
  const elements = pageElements(SOURCE);
  expect(elements.map((element) => element.name)).toEqual([
    "Page",
    "Section",
    "Metrics",
    "Callout",
    "Icon",
    "Text",
  ]);
  const callout = elements.find((element) => element.name === "Callout")!;
  expect(SOURCE.slice(callout.start, callout.end)).toBe(
    '<Callout icon={<Icon name="info" />}>Rent is due on the first.</Callout>',
  );
  const page = elements[0]!;
  expect(SOURCE.slice(page.start, page.end).startsWith("<Page")).toBe(true);
  expect(SOURCE.slice(page.start, page.end).endsWith("</Page>")).toBe(true);
});

it("stamps the range into the compiled page without moving anything else", () => {
  const stamped = stampElements(SOURCE);
  expect(stamped.split("\n")).toHaveLength(SOURCE.split("\n").length);
  const metrics = pageElements(SOURCE).find((element) => element.name === "Metrics")!;
  expect(compilePageSource(SOURCE)).toContain(
    `'data-rk': "${metrics.start}:${metrics.end}:${metrics.hash}:Metrics"`,
  );
});

it("reads ranges from the page, not from the comment that declares its sources", () => {
  const withSources = `/* page-sources\n{"a":{"value":1}}\n*/\n${SOURCE}`;
  const text = pageElements(withSources).find((element) => element.name === "Text")!;
  expect(withSources.slice(text.start, text.end)).toBe("<Text>Closing note</Text>");
  expect(compilePageSource(withSources)).toContain(`${text.start}:${text.end}:`);
});

it("keeps an anchor on its element when the page changed above it", () => {
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const edited = SOURCE.replace(
    '<Page title="Budget">',
    '<Page title="Household budget for the year">',
  );
  const found = resolveAnchor(pageElements(edited), {
    start: anchor.start,
    end: anchor.end,
    hash: anchor.hash,
  });
  expect(found && edited.slice(found.start, found.end)).toBe(
    SOURCE.slice(anchor.start, anchor.end),
  );
  expect(found?.start).toBeGreaterThan(anchor.start);
});

it("loses an anchor whose text was edited", () => {
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const edited = SOURCE.replace("Rent is due on the first.", "Rent is due on the 5th.");
  const base = { start: anchor.start, end: anchor.end, hash: anchor.hash };
  expect(resolveAnchor(pageElements(edited), base)).toBeNull();
});

it("never moves a lost block to another one or to the section around it", () => {
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const edited = SOURCE.replace(/<Callout[\s\S]*?<\/Callout>/, "");
  expect(
    resolveAnchor(pageElements(edited), {
      start: anchor.start,
      end: anchor.end,
      hash: anchor.hash,
    }),
  ).toBeNull();
});

it("hashes text so that one changed character gives another hash", () => {
  expect(sourceHash("<Text>a</Text>")).toMatch(/^[0-9a-f]{8}$/);
  expect(sourceHash("<Text>a</Text>")).not.toBe(sourceHash("<Text>b</Text>"));
});

it("loses an anchor that moved when several blocks now have its text", () => {
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const callout = SOURCE.slice(anchor.start, anchor.end);
  const doubled = `${callout}\n${SOURCE.replace(callout, `<Text>x</Text>${callout}`)}`;
  expect(resolveAnchor(pageElements(doubled), { start: 0, end: 5, hash: anchor.hash })).toBeNull();
});
