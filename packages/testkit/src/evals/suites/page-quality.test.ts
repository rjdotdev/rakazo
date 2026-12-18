import { describe, expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { EMPTY_SETTINGS } from "../cases.js";
import { PAGE_QUALITY_CASES, PAGE_REQUESTS, pageShape, variety } from "./page-quality.js";

type Pages = NonNullable<Evidence["pages"]>;

const page = (
  source: string,
  facts: Partial<NonNullable<Pages[number]["render"]>["facts"]> = {},
) => ({
  title: "T",
  currentVersion: 1,
  source,
  render: {
    images: [{ name: "desktop.jpg", mimeType: "image/jpeg" as const, base64: "AA==" }],
    facts: {
      height: { desktop: 900, mobile: 1200 },
      overflowsMobile: false,
      controls: [],
      ...facts,
    },
  },
});

const evidence = (pages: Pages): Evidence => ({
  pages,
  text: "",
  files: {},
  records: [],
  notes: [],
  calls: [],
  routines: [],
  memory: "",
  approvalPending: false,
  pendingApproval: null,
  priorMemory: "",
  toolNames: [],
  toolCalls: [],
  finalStep: 1,
  settings: EMPTY_SETTINGS,
  settingsBefore: EMPTY_SETTINGS,
  messaging: { originThreadId: null, outbound: [] },
});

const failed = (id: string, pages: Pages) =>
  PAGE_QUALITY_CASES.find((c) => c.id === id)!
    .grade(evidence(pages))
    .filter((criterion) => !criterion.pass)
    .map((criterion) => criterion.id);

const SHAPES = [
  `<Page title="A" accent="#0d9488"><Statement figure="1">x</Statement><Gauge value={1} /></Page>`,
  `<Page title="B" accent={"#be123c"}><Timeline items={[]} /><Table columns={[]} rows={[]} /></Page>`,
  `<Page title="C" accent="#4338ca"><Countdown to="2027-01-01" /><Segmented options={[]} /></Page>`,
  `<Page title="D" accent="#b45309"><Metrics metrics={[]} /><Bars bars={[]} /></Page>`,
  `<Page title="E" accent="#0e7490"><Clock /><Rows rows={[]} /></Page>`,
  `<Page title="F"><Callout lead="x" /><Steps steps={[]} /></Page>`,
  `<Page title="G" accent="#6d28d9"><Quote>q</Quote><ProsCons pros={[]} cons={[]} /></Page>`,
  `<Page title="H" accent="#15803d"><Diagram nodes={[]} edges={[]} /></Page>`,
];

describe("page quality evals", () => {
  it("asks eight different things, each with a case of its own and one for the batch", () => {
    expect(PAGE_REQUESTS).toHaveLength(8);
    expect(PAGE_QUALITY_CASES.map((c) => c.id)).toEqual([
      ...PAGE_REQUESTS.map((r) => `page-quality-${r.id}`),
      "page-variety",
    ]);
    expect(PAGE_QUALITY_CASES.every((c) => c.renderPages)).toBe(true);
  });

  it("fails a page that did not draw or scrolls sideways on a phone, and passes a sound one", () => {
    const id = "page-quality-memo";
    expect(failed(id, [page("")])).toEqual([]);
    expect(failed(id, [page("", { error: "boom" })])).toEqual(["draws"]);
    expect(failed(id, [page("", { overflowsMobile: true })])).toEqual(["fits-a-phone"]);
    expect(failed(id, [page(""), page("")])).toEqual(["one-page"]);
  });

  it("gives the judge the page's pictures and the buttons that did nothing", () => {
    const input = PAGE_QUALITY_CASES.find((c) => c.id === "page-quality-memo")!.judge!(
      evidence([page("<Page />", { controls: [{ label: "Export", changed: false }] })]),
    );
    expect(input.images?.map((image) => image.name)).toEqual(["desktop.jpg"]);
    expect(input.evidence).toMatchObject({ controls: [{ label: "Export", changed: false }] });
  });

  it("reads what a page opens with and its accent", () => {
    expect(pageShape(SHAPES[0]!)).toMatchObject({ opening: "Statement", accent: "#0d9488" });
    expect(pageShape(SHAPES[1]!).accent).toBe("#be123c");
    expect(pageShape(SHAPES[5]!)).toMatchObject({ opening: "Callout", accent: undefined });
    // Words inside a string are not elements.
    const quoted = pageShape(`<Page title="x"><Text>{"<Gauge accent='#123456'>"}</Text></Page>`);
    expect([...quoted.parts]).toEqual(["Page", "Text"]);
    expect(quoted.accent).toBeUndefined();
  });

  it("passes eight differently built pages and fails eight copies of one", () => {
    const id = "page-variety";
    expect(
      failed(
        id,
        SHAPES.map((source) => page(source)),
      ),
    ).toEqual([]);
    const same = SHAPES.map(() => page(SHAPES[3]!));
    expect(failed(id, same)).toEqual([
      "different-openings",
      "different-accents",
      "built-differently",
    ]);
    expect(variety(SHAPES.slice(0, 2)).similarity).toBeLessThan(0.5);
  });
});
