import { expect, it } from "vitest";
import {
  changedElements,
  pageElements,
  resolveAnchor,
  sourceHash,
  stampElements,
} from "./anchors.js";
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
  const found = resolveAnchor(edited, {
    start: anchor.start,
    end: anchor.end,
    hash: anchor.hash,
  });
  expect(found && edited.slice(found.start, found.end)).toBe(
    SOURCE.slice(anchor.start, anchor.end),
  );
  expect(found?.start).toBeGreaterThan(anchor.start);
});

it("loses an anchor whose text was edited, unless its words or quote still name one element", () => {
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const edited = SOURCE.replace("Rent is due on the first.", "Rent is due on the 5th.");
  const base = { start: anchor.start, end: anchor.end, hash: anchor.hash };
  expect(resolveAnchor(edited, base)).toBeNull();
  // A small rewording of the block it showed is still that block, if it is of the same kind.
  expect(
    resolveAnchor(edited, { ...base, component: "Callout" }, "Rent is due on the first."),
  ).toMatchObject({ name: "Callout" });
  expect(
    resolveAnchor(edited, { ...base, component: "Callout" }, "Something else entirely"),
  ).toBeNull();
  expect(
    resolveAnchor(edited, { ...base, component: "Callout" }, "Rent is due on the first.")?.name,
  ).not.toBe("Text");
  expect(resolveAnchor(edited, { ...base, quote: "Rent is due" })).toMatchObject({
    name: "Callout",
  });
  expect(resolveAnchor(edited, { ...base, quote: "no such words" })).toBeNull();
});

it("falls back to the section around a block whose text and words are gone", () => {
  const section = pageElements(SOURCE).find((element) => element.name === "Section")!;
  const anchor = pageElements(SOURCE).find((element) => element.name === "Callout")!;
  const edited = SOURCE.replace(/<Callout[\s\S]*?<\/Callout>/, "");
  const found = resolveAnchor(
    edited,
    {
      start: anchor.start,
      end: anchor.end,
      hash: anchor.hash,
      component: "Callout",
      parent: { component: "Section", occurrence: 0 },
    },
    "Rent is due on the first.",
  );
  expect(found?.name).toBe("Section");
  expect(found?.start).toBe(section.start);
});

it("names the innermost elements an edit changed, and the ones it added", () => {
  const edited = SOURCE.replace("Rent is due on the first.", "Rent is due on the 5th.").replace(
    "</Section>",
    "  <Text>New</Text>\n      </Section>",
  );
  const changed = changedElements(SOURCE, edited);
  expect(changed.map((element) => edited.slice(element.start, element.end))).toEqual([
    '<Callout icon={<Icon name="info" />}>Rent is due on the 5th.</Callout>',
    "<Text>New</Text>",
  ]);
  expect(changedElements(SOURCE, SOURCE)).toEqual([]);
});

it("hashes text so that one changed character gives another hash", () => {
  expect(sourceHash("<Text>a</Text>")).toMatch(/^[0-9a-f]{8}$/);
  expect(sourceHash("<Text>a</Text>")).not.toBe(sourceHash("<Text>b</Text>"));
});
