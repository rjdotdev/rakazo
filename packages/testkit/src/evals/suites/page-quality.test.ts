import { describe, expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { EMPTY_SETTINGS } from "../cases.js";
import { PAGE_QUALITY_CASES } from "./page-quality.js";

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

describe("page quality evals", () => {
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
});
