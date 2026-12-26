import { findPageSpot } from "@rakazo/core/page-spots";
import { describe, expect, it } from "vitest";
import {
  checkPageEdit,
  followPageSpots,
  outsidePageSpots,
  pageListUses,
  pageSpotValues,
} from "./page-edit.js";
import { markPageSource, pageSourceMarks } from "./page-marks.js";
import { checkPageSource } from "./validate.js";

const SPENDING_PAGE = `/* page-sources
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
function spot(code: string, source = SPENDING_PAGE) {
  const mark = pageSourceMarks(source).find(({ start }) => source.startsWith(code, start));
  if (!mark) throw new Error(`no element starts with ${code}`);
  return mark;
}

function edit(changes: [string, string][], ...spots: { start: number; end: number }[]) {
  const after = changes.reduce((source, [find, replace]) => {
    expect(source.split(find)).toHaveLength(2);
    return source.replace(find, () => replace);
  }, SPENDING_PAGE);
  expect(checkPageSource(after)).toMatchObject({ ok: true });
  return checkPageEdit(SPENDING_PAGE, after, spots);
}

const chart = spot("<LineChart");
const table = spot("<Table");
const refused = (...shared: string[]) => expect.objectContaining({ ok: false, shared });
const outside = (...names: string[]) => ({ ok: false, shared: [], outside: names });

describe("what comments on a page may change", () => {
  it("takes a change inside a spot and refuses the block beside it", () => {
    const inside: [string, string] = ["points={months}", 'points={months} unit="people"'];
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
    const title = pageSourceMarks(SPENDING_PAGE).find(({ name }) => name === "Page.title")!;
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
    const code = SPENDING_PAGE.slice(rows.start, rows.end);
    expect(edit([[code, "null"]], rows)).toMatchObject({ ok: true });
  });

  it("refuses to hide what stands between two spots", () => {
    const rent = spot("<Table");
    const heading = spot("<Section");
    const after = SPENDING_PAGE.replace(
      SPENDING_PAGE.slice(heading.start, heading.end),
      "{/*",
    ).replace(SPENDING_PAGE.slice(rent.start, rent.end), "*/}<Section>");
    expect(checkPageEdit(SPENDING_PAGE, after, [heading, rent])).toMatchObject({ ok: false });
  });

  it("refuses new code beside a constant it may change", () => {
    const after = SPENDING_PAGE.replace(
      '  { label: "Nov", value: 28 },\n]',
      "], Card = () => null",
    );
    expect(after).not.toBe(SPENDING_PAGE);
    expect(checkPageEdit(SPENDING_PAGE, after, [chart])).toMatchObject({ ok: false });
  });

  it("leaves pictures and text outside the spots to be read apart", () => {
    const outside = outsidePageSpots(SPENDING_PAGE, [chart, table]);
    expect(outside).not.toContain("LineChart");
    expect(outside).not.toContain("Nov");
    expect(outside).not.toContain("Rent");
    expect(outside).toContain("money");
    expect(outside).toContain("5000");
  });
});

describe("where the spots stand after a save", () => {
  const first = SPENDING_PAGE.replace("points={months}", 'points={months} unit="people" floor={0}');

  it("follows a spot its own save made longer, so a second save still fits", () => {
    const [now] = followPageSpots([SPENDING_PAGE, first], [chart]);
    expect(first.slice(now!.start, now!.end)).toContain("floor={0}");
    const second = first.replace("floor={0}", "floor={10}").replace("value: 28", "value: 31");
    expect(checkPageEdit(first, second, [now!])).toMatchObject({ ok: true });
    expect(checkPageEdit(first, second.replace("Up from", "On"), [now!])).toMatchObject({
      ok: false,
    });
  });

  it("finds a spot again after someone else changed the page above it", () => {
    const other = SPENDING_PAGE.replace('heading="Hires"', 'heading="All hires this year"');
    const [now] = followPageSpots([SPENDING_PAGE, other], [chart]);
    expect(other.slice(now!.start, now!.end)).toBe(SPENDING_PAGE.slice(chart.start, chart.end));
  });

  it("closes a spot that someone else changed or removed", () => {
    const stat = spot("<Stat");
    const other = SPENDING_PAGE.replace('value="12"', 'value="99"').replace("Autumn", "Winter");
    expect(followPageSpots([SPENDING_PAGE, other], [stat])).toEqual([]);
  });

  it("works with a comment on a block and one on something inside it", () => {
    const section = spot("<Section");
    const after = SPENDING_PAGE.replace("Up from last month.", "Up a lot.");
    const check = checkPageEdit(SPENDING_PAGE, after, [spot("<Text>Up"), section]);
    expect(check).toMatchObject({ ok: true, spots: [{ start: section.start }] });
  });
});

const TEAM_PAGE = `/* page-sources
{"visits": {"snapshot": {"web": 10, "app": 20}}, "bugs": {"collection": "c-bugs"}, "tasks": {"collection": "c-tasks"}, "people": {"collection": "c-people"}}
*/
import { Page, Text, Section, Callout, Grid, Columns, RecordTable, useSource, useCollection } from "rakazo/page";

const data = {
  hires: [{ label: "Q1", value: 4 }, { label: "Q2", value: 7 }],
  costs: [{ label: "Q1", value: 90 }],
};
const team = [
  { name: "Ana", role: "Lead" },
  { name: "Ben", role: "Engineer" },
  { name: "Cleo", role: "Designer" },
];
const { costs } = data;
const unused = 1;

const Visits = () => {
  const visits = useSource("visits");
  const rows = [visits.value.app];
  return <Callout label="App" value={rows[0]} />;
};
const Costs = () => {
  const rows = costs;
  return <Columns points={rows} />;
};

export default function Team() {
  const visits = useSource("visits");
  const bugs = useCollection("bugs");
  const tasks = useCollection("tasks");
  return (
    <Page title="Team">
      <Section heading="Hires">
        <Columns points={data.hires} />
      </Section>
      <Costs />
      <Callout label="Web" value={visits.value.web} />
      <Visits />
      <Grid>
        {team.map((person) => (
          <Section key={person.name} heading={person.name}>
            <Text>{person.role}</Text>
          </Section>
        ))}
      </Grid>
      <RecordTable items={bugs} />
      <Text>{bugs.length} bugs</Text>
      <RecordTable items={tasks} />
      <Text>The end.</Text>
    </Page>
  );
}
`;

describe("what belongs to a commented part", () => {
  const at = (code: string, repeat?: number) => {
    const { start, end } = spot(code, TEAM_PAGE);
    return { start, end, ...(repeat === undefined ? {} : { repeat }) };
  };
  const change = (
    changes: [string, string][],
    ...places: { start: number; end: number; repeat?: number }[]
  ) => {
    const after = changes.reduce((source, [find, replace]) => {
      expect(source.split(find)).toHaveLength(2);
      return source.replace(find, () => replace);
    }, TEAM_PAGE);
    expect(checkPageSource(after)).toEqual(expect.objectContaining({ ok: true }));
    return checkPageEdit(TEAM_PAGE, after, places);
  };
  const ok = expect.objectContaining({ ok: true });
  const hires = at("<Columns points={data.hires}");
  const web = at('<Callout label="Web"');
  const end = at("<Text>The end");
  const ben = at("<Section key", 1);
  const card = "<Section key={person.name} heading={person.name}>";

  it("opens its own property of an object that other parts read too", () => {
    expect(change([["value: 7", "value: 9"]], hires)).toEqual(ok);
    expect(change([["value: 90", "value: 91"]], hires)).toEqual(outside("data.costs"));
    expect(change([["value: 7", "value: 9"]], at("<Costs"))).toEqual(outside("data.hires"));
    expect(change([["value: 90", "value: 91"]], at("<Costs"))).toEqual(ok);
  });

  it("opens its own part of an entry of the page's data", () => {
    expect(change([['"web": 10', '"web": 11']], web)).toEqual(ok);
    expect(change([['"app": 20', '"app": 21']], web)).toEqual(outside("visits.app"));
  });

  it("tells values of the same name apart by where they are declared", () => {
    expect(
      change([["rows = [visits.value.app]", "rows = [visits.value.app + 1]"]], at("<Visits")),
    ).toEqual(ok);
    expect(change([["rows = costs", "rows = costs.slice(1)"]], at("<Visits"))).toEqual(
      outside("rows"),
    );
  });

  it("takes a removed part with its line, its constant and its import", () => {
    expect(change([["        <Columns points={data.hires} />\n", ""]], hires)).toEqual(ok);
    expect(
      change(
        [
          ["        <Columns points={data.hires} />\n", ""],
          ['  hires: [{ label: "Q1", value: 4 }, { label: "Q2", value: 7 }],\n', ""],
        ],
        hires,
      ),
    ).toEqual(ok);
    expect(
      change(
        [
          ["      <Costs />\n", ""],
          ["      <Text>The end.</Text>\n", ""],
        ],
        at("<Costs"),
      ),
    ).toEqual(outside("<Text>The end.</Text>"));
  });

  it("opens new data, constants and imports that only the part uses", () => {
    const live: [string, string][] = [
      ['{"visits":', '{"fresh": {"snapshot": 3}, "visits":'],
      ["  const bugs =", '  const fresh = useSource("fresh");\n  const bugs ='],
      ["<Text>The end.</Text>", "<Status>{fresh.value + EXTRA}</Status>"],
      ["const unused = 1;", "const unused = 1;\nconst EXTRA = 2;"],
      ["import { Page,", "import { Status, Page,"],
    ];
    expect(change(live, end)).toEqual(ok);
    expect(change(live, web)).toMatchObject({ ok: false });
    // Something new that no commented part reads runs or shows for nobody who asked.
    expect(change([["const unused = 1;", "const unused = alert(1);"]], end)).toMatchObject({
      ok: false,
    });
    expect(change([["const unused = 1;", "const unused = 1;\nalert(1);"]], end)).toEqual(
      outside("alert(1);"),
    );
    expect(
      change([["const unused = 1;", "const unused = 1;\nconst more = alert(1);"]], end),
    ).toEqual(outside("more"));
  });

  it("refuses to take a name that another part reads for itself", () => {
    expect(
      change(
        [
          ["  const bugs =", "  const team = [];\n  const bugs ="],
          ["The end.", "{team.length}"],
        ],
        end,
      ),
    ).toMatchObject({ ok: false });
  });

  it("opens the commented card's own entry of a list, and no other", () => {
    expect(change([['"Engineer"', '"Lead"']], ben)).toEqual(ok);
    expect(change([['  { name: "Ben", role: "Engineer" },\n', ""]], ben)).toEqual(ok);
    expect(change([['"Designer"', '"Lead"']], ben)).toEqual(outside("team"));
    expect(change([[card, card.replace(">", " wide>")]], ben)).toMatchObject({
      ok: false,
      copies: true,
    });
  });

  it("lets the shared card read a field that only the commented entry has", () => {
    const note: [string, string] = ['role: "Engineer"', 'role: "Engineer", note: "New"'];
    const read: [string, string] = [
      "<Text>{person.role}</Text>",
      "<Text>{person.role}</Text>\n            {person.note && <Text>{person.note}</Text>}",
    ];
    expect(change([note, read], ben)).toEqual(ok);
    expect(
      change([note, ['role: "Designer"', 'role: "Designer", note: "Old"'], read], ben),
    ).toMatchObject({ ok: false });
    expect(
      change([note, [read[0], read[1].replace("person.note &&", "true &&")]], ben),
    ).toMatchObject({ ok: false });
  });

  it("opens the card's code when every card is commented on", () => {
    const all = [0, 1, 2].map((repeat) => at("<Section key", repeat));
    expect(change([[card, card.replace(">", ' id="x">')]], ...all)).toEqual(ok);
  });

  it("tells the bot what belongs to the parts", () => {
    expect(pageSpotValues(TEAM_PAGE, [hires, web]).own).toEqual([
      "visits.web",
      "data.hires",
      "visits",
    ]);
    expect(pageSpotValues(TEAM_PAGE, [ben]).entries.get(ben)).toBe(
      '{ name: "Ben", role: "Engineer" }',
    );
  });

  it("follows a card whose list was put in another order, and a card that was removed", () => {
    const line = '  { name: "Ben", role: "Engineer" },\n';
    const last = '  { name: "Cleo", role: "Designer" },\n';
    const moved = TEAM_PAGE.replace(line, "").replace(last, last + line);
    expect(followPageSpots([TEAM_PAGE, moved], [ben])).toMatchObject([{ repeat: 2 }]);
    const gone = TEAM_PAGE.replace(line, "").replace("The end", "An end");
    expect(followPageSpots([TEAM_PAGE, gone], [ben])).toEqual([]);
  });

  it("tells where the page shows each of its lists", () => {
    const uses = (source: string, ...places: { start: number; end: number }[]) =>
      Object.fromEntries(pageListUses(source, places));
    const tasks = at("<RecordTable items={tasks}");
    const bugs = at("<RecordTable items={bugs}");
    const count = at("<Text>{bugs.length}");
    expect(uses(TEAM_PAGE, tasks)).toEqual({ bugs: "outside", tasks: "inside", people: "unread" });
    // One of two parts that show the same list leaves it closed; both open it.
    expect(uses(TEAM_PAGE, bugs)).toMatchObject({ bugs: "outside" });
    expect(uses(TEAM_PAGE, bugs, count)).toMatchObject({ bugs: "inside", tasks: "outside" });
    // An id worked out while the page runs could be any of them.
    const dynamic = TEAM_PAGE.replace('useCollection("bugs")', 'useCollection(["bugs"][0])');
    expect(uses(dynamic, spot("<RecordTable items={tasks}", dynamic))).toEqual({
      bugs: "outside",
      tasks: "outside",
      people: "outside",
    });
  });
});

describe("marks", () => {
  it("carries every element's place into the viewer's code without moving a line", () => {
    const { source: marked, marks } = markPageSource(SPENDING_PAGE)!;
    expect(marks).toEqual(pageSourceMarks(SPENDING_PAGE));
    expect(marked.split("\n")).toHaveLength(SPENDING_PAGE.split("\n").length);
    const check = checkPageSource(marked);
    if (!check.ok) throw new Error(check.errors.join());
    for (const { start, end, hash, name } of marks)
      expect(check.code).toContain(`"${start}:${end}:${hash}:${name}"`);
  });

  it("finds a moved block by its text, and none when it changed or there are several", () => {
    const moved = pageSourceMarks(SPENDING_PAGE.replace("Autumn", "Late autumn"));
    expect(findPageSpot(moved, chart)?.start).toBe(chart.start + 5);
    expect(findPageSpot(pageSourceMarks(SPENDING_PAGE.replace("unit", "unit")), chart)).toEqual(
      chart,
    );
    expect(
      findPageSpot(pageSourceMarks(SPENDING_PAGE.replace("points={months}", "points={[]}")), chart),
    ).toBeUndefined();
    const twice = SPENDING_PAGE.replace("<Grid>", "<Grid><Text>Up from last month.</Text>").replace(
      "Autumn",
      "Late autumn",
    );
    expect(findPageSpot(pageSourceMarks(twice), spot("<Text>Up"))).toBeUndefined();
  });
});
