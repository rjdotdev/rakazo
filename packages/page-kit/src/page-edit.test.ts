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
import { readPageTree } from "./page-source.js";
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
async function spot(code: string, source = SPENDING_PAGE) {
  const mark = (await pageSourceMarks(source)).find(({ start }) => source.startsWith(code, start));
  if (!mark) throw new Error(`no element starts with ${code}`);
  return mark;
}

/** The same for an element that may have no mark of its own. */
async function place(code: string, source: string) {
  const { elements } = (await readPageTree(source))!;
  const { start, end } = elements.find((item) => source.startsWith(code, item.start!))!;
  const marks = await pageSourceMarks(source);
  return marks.find((mark) => mark.start === start) ?? { start: start!, end: end!, copies: [] };
}

function edit(changes: [string, string][], ...spots: { start: number; end: number }[]) {
  const after = changes.reduce((source, [find, replace]) => {
    expect(source.split(find)).toHaveLength(2);
    return source.replace(find, () => replace);
  }, SPENDING_PAGE);
  expect(checkPageSource(after)).toMatchObject({ ok: true });
  return checkPageEdit(SPENDING_PAGE, after, spots);
}

const chart = await spot("<LineChart");
const table = await spot("<Table");
const refused = (...shared: string[]) => expect.objectContaining({ ok: false, shared });
const outside = (...names: string[]) => ({ ok: false, shared: [], outside: names });

describe("what comments on a page may change", () => {
  it("takes a change inside a spot and refuses the block beside it", async () => {
    const inside: [string, string] = ["points={months}", 'points={months} unit="people"'];
    expect(await edit([inside], chart)).toMatchObject({ ok: true });
    expect(await edit([inside, ["Up from", "Down from"]], chart)).toEqual(refused());
    expect(await edit([["Up from", "Down from"]], chart)).toEqual(refused());
  });

  it("opens a constant that only the spot uses, so a chart can change its numbers", async () => {
    expect(await edit([["value: 28", "value: 31"]], chart)).toMatchObject({ ok: true });
    expect(await edit([["value: 28", "value: 31"]], table)).toEqual(refused());
  });

  it("refuses a constant that another part uses too, and names it", async () => {
    expect(await edit([['"$" + n', '"€" + n']], chart)).toEqual(refused("money"));
    const both = [chart, await spot("<Text>{money(")];
    expect(await edit([['"$" + n', '"€" + n']], ...both)).toMatchObject({ ok: true });
  });

  it("opens an entry of the page's data that only the spot uses", async () => {
    expect(await edit([['"Food", 640', '"Food", 700']], table)).toMatchObject({ ok: true });
    expect(await edit([['"Food", 640', '"Food", 700']], chart)).toEqual(refused());
  });

  it("refuses an entry of the data that another part uses too, and names it", async () => {
    expect(
      await edit([['"snapshot": 5000', '"snapshot": 6000']], await spot("<Text>{money(")),
    ).toEqual(refused("goal"));
  });

  it("changes one use of a component, never its other copies", async () => {
    const open = await spot("<Stat");
    expect(await edit([['value="12"', 'value="13"']], open)).toMatchObject({ ok: true });
    expect(await edit([['value="7"', 'value="8"']], open)).toEqual(refused());
    expect(await edit([["<strong>{label}", "<strong>New {label}"]], open)).toEqual(refused("Stat"));
    expect(
      await edit(
        [['<Stat label="Open" value="12" />', "<article><Text>13 open</Text></article>"]],
        open,
      ),
    ).toMatchObject({ ok: true });
  });

  it("opens only the title when the title was picked", async () => {
    const title = (await pageSourceMarks(SPENDING_PAGE)).find(({ name }) => name === "Page.title")!;
    expect(await edit([['title="Budget"', 'title="Budget 2027"']], title)).toMatchObject({
      ok: true,
    });
    expect(await edit([['title="Budget"', 'title={"Budget"} width="wide"']], title)).toEqual(
      refused(),
    );
    expect(await edit([["Autumn", "Winter"]], title)).toEqual(refused());
  });

  it("takes a removed block, and several in place of one", async () => {
    expect(await edit([["<LineChart points={months} format={money} />", ""]], chart)).toMatchObject(
      {
        ok: true,
      },
    );
    expect(
      await edit([["<LineChart points", "<Text>First</Text>\n        <LineChart points"]], chart),
    ).toMatchObject({ ok: true });
    const rows = await spot("<Rows");
    const code = SPENDING_PAGE.slice(rows.start, rows.end);
    expect(await edit([[code, "null"]], rows)).toMatchObject({ ok: true });
  });

  it("refuses to hide what stands between two spots", async () => {
    const rent = await spot("<Table");
    const heading = await spot("<Section");
    const after = SPENDING_PAGE.replace(
      SPENDING_PAGE.slice(heading.start, heading.end),
      "{/*",
    ).replace(SPENDING_PAGE.slice(rent.start, rent.end), "*/}<Section>");
    expect(await checkPageEdit(SPENDING_PAGE, after, [heading, rent])).toMatchObject({ ok: false });
  });

  it("refuses new code beside a constant it may change", async () => {
    const after = SPENDING_PAGE.replace(
      '  { label: "Nov", value: 28 },\n]',
      "], Card = () => null",
    );
    expect(after).not.toBe(SPENDING_PAGE);
    expect(await checkPageEdit(SPENDING_PAGE, after, [chart])).toMatchObject({ ok: false });
  });

  it("leaves pictures and text outside the spots to be read apart", async () => {
    const outside = await outsidePageSpots(SPENDING_PAGE, [chart, table]);
    expect(outside).not.toContain("LineChart");
    expect(outside).not.toContain("Nov");
    expect(outside).not.toContain("Rent");
    expect(outside).toContain("money");
    expect(outside).toContain("5000");
  });
});

describe("where the spots stand after a save", () => {
  const first = SPENDING_PAGE.replace("points={months}", 'points={months} unit="people" floor={0}');

  it("follows a spot its own save made longer, so a second save still fits", async () => {
    const [now] = await followPageSpots([SPENDING_PAGE, first], [chart]);
    expect(first.slice(now!.start, now!.end)).toContain("floor={0}");
    const second = first.replace("floor={0}", "floor={10}").replace("value: 28", "value: 31");
    expect(await checkPageEdit(first, second, [now!])).toMatchObject({ ok: true });
    expect(await checkPageEdit(first, second.replace("Up from", "On"), [now!])).toMatchObject({
      ok: false,
    });
  });

  it("finds a spot again after someone else changed the page above it", async () => {
    const other = SPENDING_PAGE.replace('heading="Hires"', 'heading="All hires this year"');
    const [now] = await followPageSpots([SPENDING_PAGE, other], [chart]);
    expect(other.slice(now!.start, now!.end)).toBe(SPENDING_PAGE.slice(chart.start, chart.end));
  });

  it("closes a spot that someone else changed or removed", async () => {
    const stat = await spot("<Stat");
    const other = SPENDING_PAGE.replace('value="12"', 'value="99"').replace("Autumn", "Winter");
    expect(await followPageSpots([SPENDING_PAGE, other], [stat])).toEqual([]);
  });

  it("works with a comment on a block and one on something inside it", async () => {
    const section = await spot("<Section");
    const after = SPENDING_PAGE.replace("Up from last month.", "Up a lot.");
    const places = [await spot("<Text>Up"), section];
    expect(await checkPageEdit(SPENDING_PAGE, after, places)).toMatchObject({ ok: true });
    const now = await followPageSpots([SPENDING_PAGE, after], places);
    expect(now.map(({ start }) => start)).toEqual([section.start, section.start]);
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

describe("what belongs to a commented part", async () => {
  const at = async (code: string, repeat?: number) => {
    const { start, end, copies } = await spot(code, TEAM_PAGE);
    return { start, end, ...(repeat === undefined ? {} : { repeat, copy: copies![repeat] }) };
  };
  const change = async (
    changes: [string, string][],
    ...places: { start: number; end: number; repeat?: number }[]
  ) => {
    const after = changes.reduce((source, [find, replace]) => {
      expect(source.split(find)).toHaveLength(2);
      return source.replace(find, () => replace);
    }, TEAM_PAGE);
    expect(checkPageSource(after)).toEqual(expect.objectContaining({ ok: true }));
    return await checkPageEdit(TEAM_PAGE, after, places);
  };
  const ok = expect.objectContaining({ ok: true });
  const hires = await at("<Columns points={data.hires}");
  const web = await at('<Callout label="Web"');
  const end = await at("<Text>The end");
  const ben = await at("<Section key", 1);
  const card = "<Section key={person.name} heading={person.name}>";

  it("opens its own property of an object that other parts read too", async () => {
    expect(await change([["value: 7", "value: 9"]], hires)).toEqual(ok);
    expect(await change([["value: 90", "value: 91"]], hires)).toEqual(outside("data.costs"));
    expect(await change([["value: 7", "value: 9"]], await at("<Costs"))).toEqual(
      outside("data.hires"),
    );
    expect(await change([["value: 90", "value: 91"]], await at("<Costs"))).toEqual(ok);
  });

  it("opens its own part of an entry of the page's data", async () => {
    expect(await change([['"web": 10', '"web": 11']], web)).toEqual(ok);
    expect(await change([['"app": 20', '"app": 21']], web)).toEqual(outside("visits.app"));
  });

  it("tells values of the same name apart by where they are declared", async () => {
    expect(
      await change(
        [["rows = [visits.value.app]", "rows = [visits.value.app + 1]"]],
        await at("<Visits"),
      ),
    ).toEqual(ok);
    expect(await change([["rows = costs", "rows = costs.slice(1)"]], await at("<Visits"))).toEqual(
      outside("rows"),
    );
  });

  it("takes a removed part with its line, its constant and its import", async () => {
    expect(await change([["        <Columns points={data.hires} />\n", ""]], hires)).toEqual(ok);
    expect(
      await change(
        [
          ["        <Columns points={data.hires} />\n", ""],
          ['  hires: [{ label: "Q1", value: 4 }, { label: "Q2", value: 7 }],\n', ""],
        ],
        hires,
      ),
    ).toEqual(ok);
    expect(
      await change(
        [
          ["      <Costs />\n", ""],
          ["      <Text>The end.</Text>\n", ""],
        ],
        await at("<Costs"),
      ),
    ).toEqual(outside("<Text>The end.</Text>"));
  });

  it("opens new data, constants and imports that only the part uses", async () => {
    const live: [string, string][] = [
      ['{"visits":', '{"fresh": {"snapshot": 3}, "visits":'],
      ["  const bugs =", '  const fresh = useSource("fresh");\n  const bugs ='],
      ["<Text>The end.</Text>", "<Status>{fresh.value + EXTRA}</Status>"],
      ["const unused = 1;", "const unused = 1;\nconst EXTRA = 2;"],
      ["import { Page,", "import { Status, Page,"],
    ];
    expect(await change(live, end)).toEqual(ok);
    expect(await change(live, web)).toMatchObject({ ok: false });
    // Something new that no commented part reads runs or shows for nobody who asked.
    expect(await change([["const unused = 1;", "const unused = alert(1);"]], end)).toMatchObject({
      ok: false,
    });
    expect(await change([["const unused = 1;", "const unused = 1;\nalert(1);"]], end)).toEqual(
      outside("alert(1);"),
    );
    expect(
      await change([["const unused = 1;", "const unused = 1;\nconst more = alert(1);"]], end),
    ).toEqual(outside("more"));
  });

  it("refuses to take a name that another part reads for itself", async () => {
    expect(
      await change(
        [
          ["  const bugs =", "  const team = [];\n  const bugs ="],
          ["The end.", "{team.length}"],
        ],
        end,
      ),
    ).toMatchObject({ ok: false });
  });

  it("opens the commented card's own entry of a list, and no other", async () => {
    expect(await change([['"Engineer"', '"Lead"']], ben)).toEqual(ok);
    expect(await change([['  { name: "Ben", role: "Engineer" },\n', ""]], ben)).toEqual(ok);
    expect(await change([['"Designer"', '"Lead"']], ben)).toEqual(outside("team"));
    expect(await change([[card, card.replace(">", " wide>")]], ben)).toMatchObject({
      ok: false,
      copies: "entry",
    });
  });

  it("asks before the shared card gets a look for the commented entry", async () => {
    const note: [string, string] = ['role: "Engineer"', 'role: "Engineer", note: "New"'];
    const read: [string, string] = [
      "<Text>{person.role}</Text>",
      "<Text>{person.role}</Text>\n            {person.note && <Text>{person.note}</Text>}",
    ];
    expect(await change([note], ben)).toEqual(ok);
    expect(await change([note, read], ben)).toMatchObject({ ok: false, copies: "entry" });
    expect(
      await change([note, ['role: "Designer"', 'role: "Designer", note: "Old"'], read], ben),
    ).toMatchObject({ ok: false });
    expect(
      await change([note, [read[0], read[1].replace("person.note &&", "true &&")]], ben),
    ).toMatchObject({ ok: false });
  });

  it("opens the card's code when every card is commented on", async () => {
    const all = await Promise.all([0, 1, 2].map((repeat) => at("<Section key", repeat)));
    expect(await change([[card, card.replace(">", ' id="x">')]], ...all)).toEqual(ok);
  });

  it("tells the bot what belongs to the parts", async () => {
    expect((await pageSpotValues(TEAM_PAGE, [hires, web])).own).toEqual([
      "visits.web",
      "data.hires",
      "visits",
    ]);
    expect((await pageSpotValues(TEAM_PAGE, [ben])).entries.get(ben)).toBe(
      '{ name: "Ben", role: "Engineer" }',
    );
  });

  it("follows a card whose list was put in another order, and a card that was removed", async () => {
    const line = '  { name: "Ben", role: "Engineer" },\n';
    const last = '  { name: "Cleo", role: "Designer" },\n';
    const moved = TEAM_PAGE.replace(line, "").replace(last, last + line);
    expect(await followPageSpots([TEAM_PAGE, moved], [ben])).toMatchObject([{ repeat: 2 }]);
    const gone = TEAM_PAGE.replace(line, "").replace("The end", "An end");
    expect(await followPageSpots([TEAM_PAGE, gone], [ben])).toEqual([]);
  });

  it("tells where the page shows each of its lists", async () => {
    const uses = async (source: string, ...places: { start: number; end: number }[]) =>
      Object.fromEntries(await pageListUses(source, places));
    const tasks = await at("<RecordTable items={tasks}");
    const bugs = await at("<RecordTable items={bugs}");
    const count = await at("<Text>{bugs.length}");
    expect(await uses(TEAM_PAGE, tasks)).toEqual({
      bugs: "outside",
      tasks: "inside",
      people: "unread",
    });
    // One of two parts that show the same list leaves it closed; both open it.
    expect(await uses(TEAM_PAGE, bugs)).toMatchObject({ bugs: "outside" });
    expect(await uses(TEAM_PAGE, bugs, count)).toMatchObject({ bugs: "inside", tasks: "outside" });
    // An id worked out while the page runs could be any of them.
    const dynamic = TEAM_PAGE.replace('useCollection("bugs")', 'useCollection(["bugs"][0])');
    expect(await uses(dynamic, await spot("<RecordTable items={tasks}", dynamic))).toEqual({
      bugs: "outside",
      tasks: "outside",
      people: "outside",
    });
  });
});

/** Lists drawn as pages draw them. `CARD` is what one entry becomes. */
const listPage = (drawn: string, more = "") => `const team = [
  { name: "Ana", role: "Lead", years: 4, active: true },
  { name: "Ben", role: "Engineer", years: 2, active: true },
  { name: "Cleo", role: "Designer", years: 7, active: false },
];
const others = [{ name: "Dan", role: "Sales", years: 1, active: true }];
${more}
export default function Team() {
  const [open, setOpen] = useState(true);
  return (
    <Page title="Team">
      <Text>Our people.</Text>
      ${drawn}
      <Text>The end.</Text>
    </Page>
  );
}
`;
const CARD = "<Callout key={person.name}><Text>{person.role}</Text></Callout>";
const cards = (list: string) => `<Grid>{${list}.map((person) => ${CARD})}</Grid>`;

describe("one card of a list, however the page draws it", () => {
  const SHAPES: Record<string, string> = {
    "as it is": listPage(cards("team")),
    "a condition around the card": listPage(
      `<Grid>{team.map((person) => person.active && ${CARD})}</Grid>`,
    ),
    "a choice of cards": listPage(
      `<Grid>{team.map((person) => person.years > 9 ? <Text key={person.name}>{person.name}</Text> : ${CARD})}</Grid>`,
    ),
    "a function with names of its own": listPage(
      `<Grid>{team.map(({ name, role }) => { if (!role) return null; return ${CARD.replaceAll("person.", "")}; })}</Grid>`,
    ),
    "a function with a name": listPage(
      "<Grid>{team.map(card)}</Grid>",
      `const card = (person) => ${CARD};`,
    ),
    "a component for each card": listPage(
      "<Grid>{team.map((person) => <Callout key={person.name} person={person} />)}</Grid>",
      "const Callout = ({ person }) => <Section heading={person.name}><Text>{person.role}</Text></Section>;",
    ),
    "a condition around the list": listPage(`{open && ${cards("team")}}`),
    "or nothing": listPage(cards("(team ?? [])")),
    "handed to a component": listPage(
      "<People people={team} />",
      `const People = ({ people }) => ${cards("people")};`,
    ),
  };
  const NOT_FOLLOWED: Record<string, string> = {
    filtered: listPage(cards("team.filter((person) => person.active)")),
    sorted: listPage(cards("[...team].sort((a, b) => b.years - a.years)")),
    "sorted into a copy": listPage(cards("team.toSorted((a, b) => b.years - a.years)")),
    "its first few": listPage(cards("team.slice(0, 2)")),
    "filtered, sorted and cut": listPage(
      cards("shown"),
      "const shown = team.filter((p) => p.active).toSorted((a, b) => a.years - b.years).slice(0, 5);",
    ),
    remembered: listPage(cards("shown"), "").replace(
      "  return (",
      "  const shown = useMemo(() => team.filter((p) => open || p.active), [open]);\n  return (",
    ),
    "filtered, in a condition": listPage(`{open && ${cards("team.filter((p) => p.active)")}}`),
    "one of two orders": listPage(cards("(open ? team : team.toReversed())")),
    "handed on as props": listPage(
      "<People people={team.filter((p) => p.active)} />",
      `function People(props) { return ${cards("props.people")}; }`,
    ),
    "mixed with another list": listPage(cards("[...team, ...others]")),
    "made anew": listPage(cards("team.map((p) => ({ ...p, role: p.role + '!' }))")),
    "a list in every group": listPage(
      `{["A", "B"].map((group) => <Section key={group} heading={group}>{team.map((person) => ${CARD})}</Section>)}`,
    ),
    "a component used twice": listPage(
      "<People people={team} /><People people={others} />",
      `const People = ({ people }) => ${cards("people")};`,
    ),
    "kept as state": listPage(cards("people")).replace(
      "  return (",
      "  const [people] = useState(team);\n  return (",
    ),
  };
  const comment = async (source: string, entry = 1) => {
    const { start, end, copies } = await place("<Callout key", source);
    const copy = copies?.[entry];
    return { start, end, repeat: entry, ...(copy ? { copy } : {}) };
  };
  const change = async (source: string, ...changes: [string, string][]) => {
    const after = changes.reduce((code, [find, replace]) => {
      expect(code).toContain(find);
      return code.replace(find, () => replace);
    }, source);
    expect(checkPageSource(after)).toMatchObject({ ok: true });
    return checkPageEdit(source, after, [await comment(source)]);
  };
  const LEAD: [string, string] = ['role: "Engineer"', 'role: "Lead"'];
  const NOTED: [string, string] = ['role: "Engineer"', 'role: "Engineer", note: "New"'];
  const GONE: [string, string] = [
    '  { name: "Ben", role: "Engineer", years: 2, active: true },\n',
    "",
  ];
  const TEXT = /<Text>\{(?:person\.)?role\}<\/Text>/;

  it.each(Object.entries(SHAPES))("changes only its own entry: %s", async (_, source) => {
    expect(await change(source, LEAD)).toMatchObject({ ok: true });
    expect(await change(source, GONE)).toMatchObject({ ok: true });
    expect(await change(source, ['role: "Designer"', 'role: "Lead"'])).toMatchObject({ ok: false });
    expect(await change(source, LEAD, ["The end", "An end"])).toMatchObject({ ok: false });
    // Its code draws the other cards too, and the bot is told where to change this one.
    const text = TEXT.exec(source)![0];
    expect(await change(source, [text, `<b>${text}</b>`])).toMatchObject({ ok: false });
    const at = await comment(source);
    expect((await pageSpotValues(source, [at])).entries.get(at)).toContain("Ben");
  });

  it.each(Object.entries(SHAPES).filter(([, source]) => source.includes("person.role")))(
    "asks before it gets a look of its own: %s",
    async (_, source) => {
      const text = TEXT.exec(source)![0];
      const own: [string, string] = [text, `${text}{person.note && <Text>{person.note}</Text>}`];
      expect(await change(source, NOTED)).toMatchObject({ ok: true });
      expect(await change(source, NOTED, own)).toMatchObject({ ok: false });
      expect(
        await change(source, NOTED, ['role: "Designer"', 'role: "Designer", note: "Old"'], own),
      ).toMatchObject({ ok: false });
      expect(
        await change(source, NOTED, [text, `${text}{person.name && <Text>New</Text>}`]),
      ).toMatchObject({ ok: false });
    },
  );

  it.each(Object.entries(NOT_FOLLOWED))("refuses what it cannot follow: %s", async (_, source) => {
    expect(await change(source, LEAD)).toMatchObject({ ok: false });
    const at = await comment(source);
    expect((await pageSpotValues(source, [at])).entries.size).toBe(0);
    const text = TEXT.exec(source)![0];
    expect(await change(source, [text, `<b>${text}</b>`])).toMatchObject({
      ok: false,
      copies: "unknown",
    });
  });

  it("refuses an entry that something else on the page shows or counts", async () => {
    const filtered = cards("team.filter((p) => p.active)");
    const twice = listPage(`${filtered}<Rows rows={team.map((p) => ({ title: p.name }))} />`);
    expect(await change(twice, LEAD)).toMatchObject({ ok: false, outside: ["team"] });
    const counted = listPage(
      `${cards("shown")}<Text>{shown.length} at work</Text>`,
      "const shown = team.filter((p) => p.active);",
    );
    expect(
      await change(counted, ["years: 2, active: true", "years: 2, active: false"]),
    ).toMatchObject({ ok: false });
    const first = listPage(`${cards("team")}<Text>{team[1].note}</Text>`);
    expect(await change(first, NOTED)).toMatchObject({ ok: false });
  });

  it("does not take a field read outside the cards for one of the card's own", async () => {
    const source = listPage(cards("team"));
    const after = source
      .replace('role: "Engineer"', 'role: "Engineer", note: "New"')
      .replace("<Text>The end.</Text>", "<Text>The end.{team[1].note && <b>!</b>}</Text>");
    expect(await checkPageEdit(source, after, [await comment(source)])).toMatchObject({
      ok: false,
    });
  });

  it("cannot tell two equal entries apart", async () => {
    const source = listPage(cards("team")).replace(
      '"Cleo", role: "Designer", years: 7, active: false',
      '"Ben", role: "Engineer", years: 2, active: true',
    );
    expect(await change(source, LEAD)).toMatchObject({ ok: false });
  });
});

describe("a block that a component or a condition draws", () => {
  const BLOCK = "<Section heading={heading}><Text>Rent {rent}</Text></Section>";
  const PLAIN = BLOCK.replace("{heading}", '"Costs"').replace("{rent}", "1200");
  const component = `function Costs({ rent = 1200 }) { const heading = "Costs"; return ${BLOCK}; }\n`;
  type Shape = { source: string; use: string; made?: string };
  const SHAPES: Record<string, Shape> = {
    "a component used once": {
      source: listPage("<Costs />", component),
      use: "<Costs />",
      made: component,
    },
    "a component that may draw nothing": {
      source: listPage("<Costs />", component.replace("return", "if (!rent) return null; return")),
      use: "<Costs />",
    },
    "a condition": { source: listPage(`{open && ${PLAIN}}`), use: `{open && ${PLAIN}}` },
    "a choice": {
      source: listPage(`{open ? ${PLAIN} : null}`),
      use: `{open ? ${PLAIN} : null}`,
    },
    "a fragment": { source: listPage(`<>${PLAIN}</>`), use: `<>${PLAIN}</>` },
    "a condition around a component": {
      source: listPage("{open && <Costs />}", component),
      use: "{open && <Costs />}",
      made: component,
    },
    "a component in a component": {
      source: listPage("<Outer />", `${component}const Outer = () => <Costs />;\n`),
      use: "<Outer />",
      made: `${component}const Outer = () => <Costs />;\n`,
    },
    "a constant": {
      source: listPage("{costs}", `const costs = ${PLAIN};\n`),
      use: "{costs}",
      made: `const costs = ${PLAIN};\n`,
    },
  };
  const comment = async (source: string) => {
    const { start, end } = await place("<Section", source);
    return { start, end };
  };
  const checked = async (source: string, after: string) => {
    expect(after).not.toBe(source);
    expect(checkPageSource(after)).toMatchObject({ ok: true });
    return checkPageEdit(source, after, [await comment(source)]);
  };

  it.each(Object.entries(SHAPES))("goes, but what draws it asks first: %s", async (_, shape) => {
    const { source, use, made } = shape;
    const block = /<Section.*<\/Section>/.exec(source)![0];
    const instead = source.includes(`return ${block}`) || source.includes(`costs = ${block}`);
    const gone = source.replace(block, instead || use !== block ? "null" : "");
    // The refusal of the next one tells the bot to write this instead.
    if (!use.startsWith("<>")) expect(await checked(source, gone)).toMatchObject({ ok: true });
    else expect(await checked(source, source.replace(block, "{null}"))).toMatchObject({ ok: true });
    expect(await checked(source, source.replace(block, "<Callout>Paid</Callout>"))).toMatchObject({
      ok: true,
    });
    const removed = source.replace(use, "");
    expect(await checked(source, removed)).toMatchObject({ ok: false });
    if (made) expect(await checked(source, removed.replace(made, ""))).toMatchObject({ ok: false });
    expect(await checked(source, source.replace(use, "<Callout>Paid</Callout>"))).toMatchObject({
      ok: false,
    });
    expect(await checked(source, removed.replace("The end", "An end"))).toMatchObject({
      ok: false,
    });
    // A second change finds the part where the first one left it.
    const once = source.replace("Rent", "All rent");
    const spots = await followPageSpots([source, once], [await comment(source)]);
    expect(once.slice(spots[0]!.start, spots[0]!.end)).toMatch(/^<Section/);
    expect(await checkPageEdit(once, once.replace("All rent", "The rent"), spots)).toMatchObject({
      ok: true,
    });
  });

  it("asks before the component gets a new value", async () => {
    const { source } = SHAPES["a component used once"]!;
    expect(
      await checked(source, source.replace("<Costs />", "<Costs rent={1300} />")),
    ).toMatchObject({ ok: false });
  });

  it("leaves alone what also draws something else", async () => {
    const both = listPage("<Costs />", component.replace(BLOCK, `<>${BLOCK}<Text>Note</Text></>`));
    expect(await checked(both, both.replace("<Costs />", ""))).toMatchObject({ ok: false });
    const twice = listPage("<Costs /><Costs rent={5} />", component);
    expect(await checked(twice, twice.replace("<Costs />", ""))).toMatchObject({ ok: false });
    const other = listPage(`{open ? ${PLAIN} : <Text>Closed</Text>}`);
    expect(await checked(other, other.replace("<Text>Closed</Text>", "null"))).toMatchObject({
      ok: false,
    });
    const framed = listPage(`<Grid>${PLAIN}</Grid>`);
    expect(await checked(framed, framed.replace(`<Grid>${PLAIN}</Grid>`, ""))).toMatchObject({
      ok: false,
    });
  });
});

describe("code that a page draws in several places", () => {
  const DAY = "const Day = ({ text }) => <Section><Text>{text}</Text></Section>;\n";
  const TABS = listPage('{open && <Day text="Mon" />}{!open && <Day text="Tue" />}', DAY);
  const names = async (source: string) =>
    (await pageSourceMarks(source)).map(({ name }) => name).filter((name) => name !== "Page.title");

  it("has no place of its own, so a comment goes to what uses it", async () => {
    expect((await names(TABS)).filter((name) => name !== "Text")).toEqual(["Page", "Day", "Day"]);
    const once = listPage('{open && <Day text="Mon" />}', DAY);
    expect(await names(once)).toContain("Section");
    const nested = `${DAY}const Outer = () => <Day text="Mon" />;\n`;
    expect(await names(listPage("<Outer /><Outer />", nested))).not.toContain("Section");
    const held = listPage("{open && note}{!open && note}", "const note = <Section>Hi</Section>;\n");
    // What uses it is no element, so a click has nothing else to pick.
    expect(await names(held)).toContain("Section");
    const each = listPage(
      "<Grid>{team.map((p) => <Day key={p.name} text={p.role} />)}</Grid>",
      DAY,
    );
    expect(await names(each)).toContain("Day");
    expect(await names(each)).not.toContain("Section");
  });

  it("changes at one use, and stays closed itself", async () => {
    const use = await spot('<Day text="Mon"', TABS);
    const check = (find: string, replace: string) =>
      checkPageEdit(TABS, TABS.replace(find, replace), [use]);
    expect(await check('"Mon"', '"Monday"')).toMatchObject({ ok: true });
    expect(await check('"Tue"', '"Tuesday"')).toMatchObject({ ok: false });
    expect(await check("<Text>{text}", "<Text>New {text}")).toMatchObject({
      ok: false,
      shared: ["Day"],
    });
    const inside = await place("<Section><Text>", TABS);
    expect(
      await checkPageEdit(TABS, TABS.replace("<Text>{text}", "<Text>New {text}"), [inside]),
    ).toMatchObject({ ok: false });
  });

  it("stays closed when the page shows one card of a list it cannot follow", async () => {
    const source = listPage(cards("[...team, ...others]"));
    const { start, end } = await place("<Callout key", source);
    const after = source.replace("<Text>{person.role}", "<Text>New {person.role}");
    expect(await checkPageEdit(source, after, [{ start, end }])).toMatchObject({
      ok: false,
      copies: "unknown",
    });
  });

  it("asks when a card or a filter may read the whole list", async () => {
    for (const list of [
      "team.map((person, at, all) =>",
      "team.filter((p, at, all) => all[1].active).map((person) =>",
    ]) {
      const source = listPage(`<Grid>{${list} ${CARD})}</Grid>`);
      const { start, end, copies } = await place("<Callout key", source);
      expect(copies ?? []).toEqual([]);
      const after = source.replace('"Engineer"', '"Lead"');
      expect(await checkPageEdit(source, after, [{ start, end, repeat: 1 }])).toMatchObject({
        ok: false,
      });
    }
  });
});

it("refuses to reorder a list in place that another part shows too", async () => {
  const table = "<Table rows={team} />";
  const source = listPage(`${table}<Rows rows={team} />`);
  const change = async (from: string, to: string) =>
    checkPageEdit(source, source.replace(from, to), [await spot(from, source)]);
  const sorted = (list: string) => `<Table rows={${list}.sort((a, b) => a.years - b.years)} />`;
  expect(await change(table, sorted("team"))).toMatchObject({ ok: false, shared: ["team"] });
  expect(await change(table, sorted("[...team]"))).toMatchObject({ ok: true });
  const alone = listPage(table);
  expect(
    await checkPageEdit(alone, alone.replace(table, sorted("team")), [await spot(table, alone)]),
  ).toMatchObject({ ok: true });
});

it("fills a part again that its own save left empty", async () => {
  const text = "        <Text>Up from last month.</Text>\n";
  const gone = SPENDING_PAGE.replace(text, "");
  const spots = await followPageSpots([SPENDING_PAGE, gone], [await spot("<Text>Up")]);
  expect(spots).toHaveLength(1);
  const back = (code: string) => gone.replace("format={money} />\n", `format={money} />\n${code}`);
  expect(await checkPageEdit(gone, back(text), spots)).toMatchObject({ ok: true });
  expect(await checkPageEdit(gone, back(text).replace("Autumn", "Winter"), spots)).toMatchObject({
    ok: false,
  });
  expect(await checkPageEdit(gone, gone.replace("<Grid>", `${text}<Grid>`), spots)).toMatchObject({
    ok: false,
  });
});

describe("marks", () => {
  it("carries every element's place into the viewer's code without moving a line", async () => {
    const { source: marked, marks } = (await markPageSource(SPENDING_PAGE))!;
    expect(marks).toEqual(await pageSourceMarks(SPENDING_PAGE));
    expect(marked.split("\n")).toHaveLength(SPENDING_PAGE.split("\n").length);
    const check = checkPageSource(marked);
    if (!check.ok) throw new Error(check.errors.join());
    for (const { start, end, hash, name } of marks)
      expect(check.code).toContain(`"${start}:${end}:${hash}:${name}"`);
  });

  it("finds a moved block by its text, and none when it changed or there are several", async () => {
    const moved = await pageSourceMarks(SPENDING_PAGE.replace("Autumn", "Late autumn"));
    expect(findPageSpot(moved, chart)?.start).toBe(chart.start + 5);
    expect(
      findPageSpot(await pageSourceMarks(SPENDING_PAGE.replace("unit", "unit")), chart),
    ).toEqual(chart);
    expect(
      findPageSpot(
        await pageSourceMarks(SPENDING_PAGE.replace("points={months}", "points={[]}")),
        chart,
      ),
    ).toBeUndefined();
    const twice = SPENDING_PAGE.replace("<Grid>", "<Grid><Text>Up from last month.</Text>").replace(
      "Autumn",
      "Late autumn",
    );
    expect(findPageSpot(await pageSourceMarks(twice), await spot("<Text>Up"))).toBeUndefined();
  });
});
