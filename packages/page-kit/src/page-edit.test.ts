import { findPageSpot, pageMarks } from "@rakazo/core/page-spots";
import { describe, expect, it } from "vitest";
import { checkPageEdit, followPageSpots, outsidePageSpots, pageSourceMarks } from "./page-edit.js";
import { markPageSource } from "./page-source.js";
import { checkPageSource } from "./validate.js";

const BUDGET = `/* page-sources
{"spend": {"snapshot": {"rows": [["Rent", 1200], ["Food", 640]]}, "asOf": "2026-11-01"}, "goal": {"snapshot": 5000}}
*/
const months = [
  { label: "Oct", value: 24 },
  { label: "Nov", value: 28 },
];
const money = (n) => "$" + n;
const team = ["Ana", "Ben"];

function Stat({ label, value }) {
  return (
    <article>
      <strong>{label}</strong>
      <Text>{value}</Text>
    </article>
  );
}

export default function Budget() {
  const spend = useSource("spend");
  const goal = useSource("goal");
  const [view, setView] = useState("all");
  return (
    <Page title="Budget" summary="Autumn figures">
      <Section heading="Hires">
        <LineChart points={months} format={money} />
        <Text>Up from last month.</Text>
      </Section>
      <Grid>
        <Stat label="Open" value="12" />
        <Stat label="Closed" value="7" />
      </Grid>
      <Section heading="Spending">
        <Table columns={["What", "Cost"]} rows={spend.value.rows} />
        <Text>{money(goal.value)} to go</Text>
      </Section>
      {view === "all" ? <Rows rows={team.map((name) => ({ title: name }))} /> : <Text>Hidden</Text>}
      <Text>{team.length} people, goal {goal.value}</Text>
    </Page>
  );
}
`;

/** The mark of the element whose code starts with `code`. */
function spot(code: string, source = BUDGET) {
  const mark = pageSourceMarks(source).find(({ start }) => source.startsWith(code, start));
  if (!mark) throw new Error(`no element starts with ${code}`);
  return mark;
}

function edit(changes: [string, string][], ...spots: { start: number; end: number }[]) {
  const after = changes.reduce((source, [find, replace]) => {
    expect(source.split(find)).toHaveLength(2);
    return source.replace(find, () => replace);
  }, BUDGET);
  expect(checkPageSource(after)).toMatchObject({ ok: true });
  return checkPageEdit(BUDGET, after, spots);
}

const chart = spot("<LineChart");
const table = spot("<Table");
const refused = (...shared: string[]) => ({ ok: false, shared });

describe("what comments on a page may change", () => {
  it("takes a change inside a spot and refuses the block beside it", () => {
    const inside: [string, string] = ["points={months}", "points={months} unit=\"people\""];
    expect(edit([inside], chart)).toMatchObject({ ok: true });
    expect(edit([inside, ["Up from", "Down from"]], chart)).toEqual(refused());
    expect(edit([["Up from", "Down from"]], chart)).toEqual(refused());
  });

  it("opens a constant that only the spot uses, so a chart can change its numbers", () => {
    expect(edit([["value: 28", "value: 31"]], chart)).toMatchObject({ ok: true });
    expect(edit([["value: 28", "value: 31"]], table)).toEqual(refused());
  });

  it("refuses a constant that another part uses too, and names it", () => {
    expect(edit([['"$" + n', '"€" + n']], chart)).toEqual(refused("money"));
    const both = [chart, spot("<Text>{money(")];
    expect(edit([['"$" + n', '"€" + n']], ...both)).toMatchObject({ ok: true });
  });

  it("opens an entry of the page's data that only the spot uses", () => {
    expect(edit([['"Food", 640', '"Food", 700']], table)).toMatchObject({ ok: true });
    expect(edit([['"Food", 640', '"Food", 700']], chart)).toEqual(refused());
  });

  it("refuses an entry of the data that another part uses too, and names it", () => {
    expect(edit([['"snapshot": 5000', '"snapshot": 6000']], spot("<Text>{money("))).toEqual(
      refused("goal"),
    );
  });

  it("changes one use of a component, never its other copies", () => {
    const open = spot("<Stat");
    expect(edit([['value="12"', 'value="13"']], open)).toMatchObject({ ok: true });
    expect(edit([['value="7"', 'value="8"']], open)).toEqual(refused());
    expect(edit([["<strong>{label}", "<strong>New {label}"]], open)).toEqual(refused("Stat"));
    expect(
      edit([['<Stat label="Open" value="12" />', "<article><Text>13 open</Text></article>"]], open),
    ).toMatchObject({ ok: true });
  });

  it("opens only the title when the title was picked", () => {
    const title = pageSourceMarks(BUDGET).find(({ name }) => name === "Page.title")!;
    expect(edit([['title="Budget"', 'title="Budget 2027"']], title)).toMatchObject({ ok: true });
    expect(edit([['title="Budget"', 'title={"Budget"} width="wide"']], title)).toEqual(refused());
    expect(edit([["Autumn", "Winter"]], title)).toEqual(refused());
  });

  it("takes a removed block, and several in place of one", () => {
    expect(edit([["<LineChart points={months} format={money} />", ""]], chart)).toMatchObject({
      ok: true,
    });
    expect(
      edit([["<LineChart points", "<Text>First</Text>\n        <LineChart points"]], chart),
    ).toMatchObject({ ok: true });
    const rows = spot("<Rows");
    const code = BUDGET.slice(rows.start, rows.end);
    expect(edit([[code, "null"]], rows)).toMatchObject({ ok: true });
  });

  it("refuses to hide what stands between two spots", () => {
    const rent = spot("<Table");
    const heading = spot("<Section");
    const after = BUDGET.replace(BUDGET.slice(heading.start, heading.end), "{/*").replace(
      BUDGET.slice(rent.start, rent.end),
      "*/}<Section>",
    );
    expect(checkPageEdit(BUDGET, after, [heading, rent])).toMatchObject({ ok: false });
  });

  it("refuses new code beside a constant it may change", () => {
    const after = BUDGET.replace("  { label: \"Nov\", value: 28 },\n]", "], Card = () => null");
    expect(after).not.toBe(BUDGET);
    expect(checkPageEdit(BUDGET, after, [chart])).toMatchObject({ ok: false });
  });

  it("leaves pictures and text outside the spots to be read apart", () => {
    const outside = outsidePageSpots(BUDGET, [chart, table]);
    expect(outside).not.toContain("LineChart");
    expect(outside).not.toContain("Nov");
    expect(outside).not.toContain("Rent");
    expect(outside).toContain("money");
    expect(outside).toContain("5000");
  });
});

describe("where the spots stand after a save", () => {
  const first = BUDGET.replace("points={months}", 'points={months} unit="people" floor={0}');

  it("follows a spot its own save made longer, so a second save still fits", () => {
    const [now] = followPageSpots([BUDGET, first], [chart]);
    expect(first.slice(now!.start, now!.end)).toContain("floor={0}");
    const second = first.replace("floor={0}", "floor={10}").replace("value: 28", "value: 31");
    expect(checkPageEdit(first, second, [now!])).toMatchObject({ ok: true });
    expect(checkPageEdit(first, second.replace("Up from", "On"), [now!])).toMatchObject({
      ok: false,
    });
  });

  it("finds a spot again after someone else changed the page above it", () => {
    const other = BUDGET.replace('heading="Hires"', 'heading="All hires this year"');
    const [now] = followPageSpots([BUDGET, other], [chart]);
    expect(other.slice(now!.start, now!.end)).toBe(BUDGET.slice(chart.start, chart.end));
  });

  it("closes a spot that someone else changed or removed", () => {
    const stat = spot("<Stat");
    const other = BUDGET.replace('value="12"', 'value="99"').replace("Autumn", "Winter");
    expect(followPageSpots([BUDGET, other], [stat])).toEqual([]);
  });

  it("works with a comment on a block and one on something inside it", () => {
    const section = spot("<Section");
    const after = BUDGET.replace("Up from last month.", "Up a lot.");
    const check = checkPageEdit(BUDGET, after, [spot("<Text>Up"), section]);
    expect(check).toMatchObject({ ok: true, spots: [{ start: section.start }] });
  });
});

describe("marks", () => {
  it("carries every element's place into the viewer's code without moving a line", () => {
    const marked = markPageSource(BUDGET)!;
    expect(marked.split("\n")).toHaveLength(BUDGET.split("\n").length);
    const check = checkPageSource(marked);
    if (!check.ok) throw new Error(check.errors.join());
    expect(pageMarks(check.code)).toEqual(pageSourceMarks(BUDGET));
  });

  it("finds a moved block by its text, and none when it changed or there are several", () => {
    const moved = pageSourceMarks(BUDGET.replace("Autumn", "Late autumn"));
    expect(findPageSpot(moved, chart)?.start).toBe(chart.start + 5);
    expect(findPageSpot(pageSourceMarks(BUDGET.replace("unit", "unit")), chart)).toEqual(chart);
    expect(
      findPageSpot(pageSourceMarks(BUDGET.replace("points={months}", "points={[]}")), chart),
    ).toBeUndefined();
    const twice = BUDGET.replace("<Grid>", "<Grid><Text>Up from last month.</Text>").replace(
      "Autumn",
      "Late autumn",
    );
    expect(findPageSpot(pageSourceMarks(twice), spot("<Text>Up"))).toBeUndefined();
  });
});
