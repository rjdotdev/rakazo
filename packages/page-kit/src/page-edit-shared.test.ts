import { describe, expect, it } from "vitest";
import { checkPageEdit, followPageSpots, pageListUses } from "./page-edit.js";
import { pageSourceMarks } from "./page-marks.js";
import type { PagePlace } from "./page-open.js";
import { readPageTree } from "./page-source.js";
import { checkPageSource } from "./validate.js";

/** A page of a `body`, with `top` before its component and `state` in it. */
const page = (body: string, top = "", state = "") => `${top}
export default function App() {
  ${state}
  return (
    <Page title="Team">
      ${body}
      <Text>The end.</Text>
    </Page>
  );
}
`;
const TEAM = `const team = [
  { name: "Ada", role: "Lead", years: 9 },
  { name: "Ben", role: "Engineer", years: 2 },
  { name: "Cy", role: "Designer", years: 5 },
];
`;
const NAMES = '<Callout>{team.map((p) => p.name).join(", ")}</Callout>';
const BEN = '  { name: "Ben", role: "Engineer", years: 2 },\n';

type Change = [find: string, replace: string];
function changed(source: string, changes: readonly Change[]) {
  const after = changes.reduce((code, [find, replace]) => {
    expect(code.split(find), find).toHaveLength(2);
    return code.replace(find, () => replace);
  }, source);
  expect(checkPageSource(after)).toMatchObject({ ok: true });
  return after;
}
/** The place of the element that starts with `code`; `card` is its number in a list. */
async function at(source: string, code: string, card?: number): Promise<PagePlace> {
  const { elements } = (await readPageTree(source))!;
  const { start, end } = elements.find((item) => source.startsWith(code, item.start!))!;
  if (card === undefined) return { start: start!, end: end! };
  const marks = await pageSourceMarks(source);
  const copy = marks.find((mark) => mark.start === start)?.copies?.[card];
  return { start: start!, end: end!, repeat: card, ...(copy ? { copy } : {}) };
}
async function check(source: string, place: PagePlace, ...changes: Change[]) {
  return checkPageEdit(source, changed(source, changes), [place]);
}
const ok = { ok: true };
const asks = { ok: false };

describe("a change in place reaches everyone who has the value", () => {
  const TABLE = "<Table rows={team.map((p) => [p.name, p.years])} />";
  const SORTED = "<Table rows={sorted.map((p) => [p.name, p.years])} />";
  const both = page(`${TABLE}${NAMES}`, TEAM);
  const component = "  \n  return (";
  const HANDED = page(
    `<TeamTable people={team} />${NAMES}`,
    `${TEAM}const TeamTable = ({ people }) => <Table rows={people.map((p) => [p.name])} />;`,
  );
  const DATED = page(
    "<Text>Starts {start.toDateString()}</Text><Callout>Ends</Callout>",
    'const start = new Date("2026-03-01");',
  );
  const COUNTED = page(
    "<Callout>{rent}</Callout><Text>{rent} {total} {[...picked].length} {data.rent}</Text>",
    "let rent = 1200;\nlet total = 5;\nconst data = { rent: 1 };\nconst picked = new Set();\n",
  );
  const row = (code: string): Change => [TABLE, `<Table rows={${code}} />`];
  const callout = (code: string): Change => [
    "<Callout>{rent}</Callout>",
    `<Callout>{${code}}</Callout>`,
  ];
  type Case = [string, string, string, Change[], object];
  const CASES: Case[] = [
    [
      "a constant in the component",
      both,
      "<Table",
      [
        [TABLE, SORTED],
        [component, "  const sorted = team.sort((a, b) => b.years - a.years);\n  return ("],
      ],
      asks,
    ],
    [
      "a constant of the file",
      both,
      "<Table",
      [
        [TABLE, SORTED],
        ["];\n", "];\nconst sorted = team.sort((a, b) => b.years - a.years);\n"],
      ],
      asks,
    ],
    [
      "remembered",
      both,
      "<Table",
      [
        [TABLE, SORTED],
        [
          component,
          "  const sorted = useMemo(() => team.sort((a, b) => b.years - a.years), []);\n  return (",
        ],
      ],
      asks,
    ],
    [
      "a sorted copy",
      both,
      "<Table",
      [
        [TABLE, SORTED],
        ["];\n", "];\nconst sorted = [...team].sort((a, b) => b.years - a.years);\n"],
      ],
      ok,
    ],
    [
      "a copy sorted later",
      both,
      "<Table",
      [
        [TABLE, SORTED],
        [
          "];\n",
          "];\nconst sorted = team.slice();\nconst shown = sorted.sort((a, b) => b.years - a.years);\n",
        ],
        [NAMES, NAMES],
      ],
      asks,
    ],
    [
      "a helper only the block uses",
      both,
      "<Table",
      [
        [TABLE, "<Table rows={rowsOf()} />"],
        [
          "];\n",
          "];\nconst rowsOf = () => team.sort((a, b) => b.years - a.years).map((p) => [p.name]);\n",
        ],
      ],
      asks,
    ],
    [
      "what a component was handed",
      HANDED,
      "<TeamTable",
      [["people.map(", "people.sort((a, b) => b.years - a.years).map("]],
      asks,
    ],
    [
      "a copy of what it was handed",
      HANDED,
      "<TeamTable",
      [["people.map(", "[...people].sort((a, b) => b.years - a.years).map("]],
      ok,
    ],
    [
      "new numbers in every entry",
      both,
      "<Table",
      [row("team.map((p) => { p.years = p.years + 1; return [p.name, p.years]; })")],
      asks,
    ],
    [
      "two entries swapped",
      both,
      "<Table",
      [
        row(
          "(() => { [team[0], team[1]] = [team[1], team[0]]; return team.map((p) => [p.name]); })()",
        ),
      ],
      asks,
    ],
    [
      "a borrowed method",
      both,
      "<Table",
      [row("Array.prototype.reverse.call(team).map((p) => [p.name])")],
      asks,
    ],
    [
      "one borrowed from a new list",
      both,
      "<Table",
      [row("[].reverse.call(team).map((p) => [p.name])")],
      asks,
    ],
    [
      "an object filled in reduce",
      both,
      "<Table",
      [row("Object.entries(team.reduce((all, p) => { all[p.role] = p.years; return all; }, {}))")],
      asks,
    ],
    [
      "an object made anew in reduce",
      both,
      "<Table",
      [row("Object.entries(team.reduce((all, p) => ({ ...all, [p.role]: p.years }), {}))")],
      ok,
    ],
    [
      "an object of the block filled in a loop",
      both,
      "<Table",
      [
        row(
          "(() => { const all = {}; let sum = 0; for (const p of team) { sum += p.years; all[p.role] = sum; } return Object.entries(all); })()",
        ),
      ],
      ok,
    ],
    [
      "a date moved",
      DATED,
      "<Callout",
      [["Ends<", "Ends {new Date(start.setDate(start.getDate() + 14)).toDateString()}<"]],
      asks,
    ],
    [
      "a copy of a date moved",
      DATED,
      "<Callout",
      [["Ends<", "Ends {new Date(new Date(start).setDate(start.getDate() + 14)).toDateString()}<"]],
      ok,
    ],
    [
      "Object.assign",
      COUNTED,
      "<Callout",
      [callout("Object.assign(data, { rent: 2 }).rent")],
      asks,
    ],
    ["delete", COUNTED, "<Callout", [callout("delete data.rent && rent")], asks],
    ["set.add", COUNTED, "<Callout", [callout("picked.add(1).size")], asks],
    ["an outer variable", COUNTED, "<Callout", [callout("rent = 1300")], asks],
    ["an outer variable added to", COUNTED, "<Callout", [callout("total += rent")], asks],
  ];
  it.each(CASES)("%s", async (_, source, spot, changes, expected) => {
    expect(await check(source, await at(source, spot), ...changes)).toMatchObject(expected);
  });

  it("follows a value taken out of the data and one under a second name", async () => {
    const data = page(
      "<Table rows={people.map((p) => [p.name])} /><Text>{data.people[0].name}</Text>",
      `${TEAM.replace("const team = [", "const data = { people: [").replace("];", "] };")}const { people } = data;`,
    );
    const sort: Change = ["people.map(", "people.sort((a, b) => b.years - a.years).map("];
    expect(await check(data, await at(data, "<Table"), sort)).toMatchObject(asks);
    const alias = page(`<Table rows={own} />${NAMES}`, `${TEAM}const own = team;`);
    const own: Change = ["rows={own}", "rows={own.sort((a, b) => b.years - a.years)}"];
    expect(await check(alias, await at(alias, "<Table"), own)).toMatchObject(asks);
  });

  it("asks although the same code stands elsewhere, or stood in the part before", async () => {
    const again = page(
      `${TABLE}${NAMES}<Other />`,
      `${TEAM}function Other() { const team = [3, 1]; return <Text>{team.sort().length}</Text>; }`,
    );
    expect(await check(again, await at(again, "<Table"), row("team.sort()"))).toMatchObject(asks);
    const before = page(`<Table rows={team.sort()} />${NAMES}`, TEAM);
    const wide: Change = ["rows={team.sort()}", 'rows={team.sort()} columns={["Name"]}'];
    expect(await check(before, await at(before, "<Table"), wide)).toMatchObject(asks);
  });

  it("asks when old code gets a value it did not make", async () => {
    const own = "<Table rows={(() => { const own = [...team]; own.sort(); return own; })()} />";
    const source = page(`${own}${NAMES}`, TEAM);
    const place = await at(source, "<Table");
    expect(await check(source, place, ["own = [...team]", "own = team"])).toMatchObject(asks);
    expect(await check(source, place, ["own.sort()", "own.reverse()"])).toMatchObject(ok);
    const others = page(
      `<Table rows={(() => { const own = others; own.sort(); return own; })()} />${NAMES}`,
      `${TEAM}const others = [2, 1];`,
    );
    expect(
      await check(others, await at(others, "<Table"), ["own = others", "own = team"]),
    ).toMatchObject(asks);
  });

  it("names the code, so it can make a copy instead", async () => {
    const result = await check(both, await at(both, "<Table"), row("team.sort()"));
    expect(result).toEqual({ ok: false, shared: ["team"], outside: [], inPlace: ["team.sort()"] });
  });
});

it("gives a card the place of the commented block around it once that was saved", async () => {
  const source = page(
    `<Section heading="Team"><Text>An intro.</Text><Grid>{team.map((p) => (<Section key={p.name} heading={p.name}><Text>{p.role}</Text></Section>))}</Grid></Section>
      <Text>Budget left: $12,400</Text><Section heading="Risks">None.</Section>`,
    TEAM,
  );
  const places = [await at(source, '<Section heading="Team"'), await at(source, "<Section key", 1)];
  const intro = source.replace("<Text>An intro.</Text>", "");
  const lead = source.replace('"Engineer"', '"Lead"');
  for (const [first, second] of [
    [intro, intro.replace('"Engineer"', '"Lead"')],
    [lead, lead.replace("<Text>An intro.</Text>", "")],
  ] as const) {
    expect(await checkPageEdit(source, first, places)).toMatchObject(ok);
    const now = await followPageSpots([source, first], places);
    expect(now).toHaveLength(2);
    for (const { start, end } of now)
      expect(first.slice(start, end)).toMatch(/^<Section heading="Team">[^$]*<\/Section>$/);
    expect(await checkPageEdit(first, second, now)).toMatchObject(ok);
    const money = second.replace("$12,400", "$99");
    expect(await checkPageEdit(first, money, now)).toMatchObject(asks);
    expect(await checkPageEdit(first, money, [now[1]!])).toMatchObject(asks);
  }
});

it("reads page data under value as it does under snapshot", async () => {
  const source = (entry: string) =>
    `/* page-sources\n{"sales": ${entry}}\n*/\n${page("<Callout>{sales.value.total}</Callout><Text>Rent {sales.value.rent}</Text>", "", 'const sales = useSource("sales");')}`;
  const value = source('{"value": {"total": "$900", "rent": "$500"}}');
  const total: Change = ['"$900"', '"$100"'];
  expect(await check(value, await at(value, "<Text>The end"), total)).toMatchObject(asks);
  // Other parts read another field of it, which is not told apart under this name.
  expect(await check(value, await at(value, "<Callout"), total)).toMatchObject(asks);
  const alone = value.replace("Rent {sales.value.rent}", "Rent");
  expect(await check(alone, await at(alone, "<Callout"), total)).toMatchObject(ok);
  expect(await check(value, await at(value, "<Text>Rent"), total)).toMatchObject(asks);
  const snapshot = source('{"snapshot": {"total": "$900", "rent": "$500"}}');
  const beside: Change = ['{"snapshot"', '{"value": {"total": "$1", "rent": "$2"}, "snapshot"'];
  expect(await check(snapshot, await at(snapshot, "<Callout"), beside)).toMatchObject(asks);
});

describe("a card whose entry the other cards or other parts also get", () => {
  const LEAD: Change = ['"Engineer"', '"Lead"'];
  const list = (card: string, rest = "", top = "", state = "") =>
    page(`<Grid>{team.map(${card})}</Grid>${rest}`, `${TEAM}${top}`, state);
  const PICKED = "const [picked, setPicked] = useState(null);";
  const OPEN = "const [open, setOpen] = useState(false);";
  const ROW =
    "const Row = ({ p, onPick }) => <Callout><button onClick={() => onPick?.(p)}>{p.role}</button></Callout>;";
  it.each<[string, string, object]>([
    [
      "a second list by its number",
      list(
        "(p, i) => <Callout key={p.name}>{p.role} {scores[i]}</Callout>",
        "",
        "const scores = [10, 20, 30];",
      ),
      asks,
    ],
    [
      "the first one is the latest",
      list('(p, i) => <Callout key={p.name}>{i === 0 ? "Latest" : "Earlier"} {p.role}</Callout>'),
      asks,
    ],
    ["numbered", list("(p, i) => <Callout key={p.name}>{i + 1}. {p.role}</Callout>"), asks],
    ["the number is only its key", list("(p, i) => <Callout key={i}>{p.role}</Callout>"), ok],
    [
      "a running total",
      list(
        "(p) => { sum += p.years; return <Callout key={p.name}>{p.role} {sum}</Callout>; }",
        "",
        "",
        "let sum = 0;",
      ),
      asks,
    ],
    [
      "a title for each group",
      list(
        "(p) => { const isNew = p.role !== last; last = p.role; return <Callout key={p.name}>{isNew && <b>{p.role}</b>}</Callout>; }",
        "",
        "",
        "let last;",
      ),
      asks,
    ],
    [
      "a total of its own",
      list(
        "(p) => { let sum = 0; sum += p.years; return <Callout key={p.name}>{p.role} {sum}</Callout>; }",
      ),
      ok,
    ],
    [
      "picked into state",
      list(
        "(p) => <Callout key={p.name}><button onClick={() => setPicked(p)}>{p.role}</button></Callout>",
        "{picked && <Text>{picked.role}</Text>}",
        "",
        PICKED,
      ),
      asks,
    ],
    [
      "one field picked",
      list(
        "(p) => <Callout key={p.name}><button onClick={() => setPicked(p.role)}>{p.role}</button></Callout>",
        "<Text>{picked}</Text>",
        "",
        PICKED,
      ),
      asks,
    ],
    [
      "picked by a function of the component",
      list(
        "(p) => <Callout key={p.name}><button onClick={() => pick(p)}>{p.role}</button></Callout>",
        "{picked && <Text>{picked.role}</Text>}",
        "",
        `${PICKED} const pick = (one) => setPicked(one);`,
      ),
      asks,
    ],
    [
      "a name made in the card is picked",
      list(
        "(p) => { const { role } = p; return <Callout key={p.name}><button onClick={() => setPicked(role)}>{role}</button></Callout>; }",
        "<Text>{picked}</Text>",
        "",
        PICKED,
      ),
      asks,
    ],
    [
      "a setter given to its component",
      list(
        "(p) => <Row key={p.name} p={p} onPick={setPicked} />",
        "{picked && <Text>{picked.role}</Text>}",
        ROW,
        PICKED,
      ),
      asks,
    ],
    [
      "a button that takes nothing along",
      list(
        "(p) => <Callout key={p.name}><button onClick={() => setOpen(true)}>{p.role}</button></Callout>",
        "{open && <Text>Open</Text>}",
        "",
        OPEN,
      ),
      asks,
    ],
    [
      "the same through a function",
      list(
        "(p) => <Callout key={p.name}><button onClick={() => show()}>{p.role}</button></Callout>",
        "{open && <Text>Open</Text>}",
        "",
        `${OPEN} const show = () => setOpen(!open);`,
      ),
      asks,
    ],
    ["a component without a setter", list("(p) => <Row key={p.name} p={p} />", "", ROW), ok],
    [
      "a state read in the card",
      list("(p) => <Callout key={p.name}>{open && p.role}</Callout>", "", "", OPEN),
      ok,
    ],
  ])("%s", async (_, source, expected) => {
    const code = source.includes("<Row key") ? "<Row key" : "<Callout key";
    const place = await at(source, code, 1);
    expect(await check(source, place, LEAD)).toMatchObject(expected);
    expect(await check(source, place, [BEN, ""])).toMatchObject(expected);
  });

  it("keeps what stands after a block in a list where it was", async () => {
    const source = page(
      '<Table columns={["Name", "State", "Years"]} rows={[["Ada", <Status>Here</Status>, 3]]} />',
    );
    const place = await at(source, "<Status");
    expect(await check(source, place, ["<Status>Here</Status>, ", ""])).toMatchObject(asks);
    expect(await check(source, place, ["<Status>Here</Status>", "null"])).toMatchObject(ok);
    expect(await check(source, place, [">Here<", ">Away<"])).toMatchObject(ok);
  });

  it("asks when two parts read the list a block is written in", async () => {
    const rows =
      'const rows = [["Lease", <Status>Signed</Status>], ["Permit", <Status>Waiting</Status>]];';
    const tab = 'const [tab, setTab] = useState("a");';
    const waiting: Change = [">Waiting<", ">Refused<"];
    const two = page(
      '{tab === "a" ? <Table rows={rows} /> : <Table rows={rows.slice(1)} />}',
      rows,
      tab,
    );
    expect(await check(two, await at(two, "<Status>Waiting"), waiting)).toMatchObject(asks);
    const one = page("<Table rows={rows} />", rows);
    expect(await check(one, await at(one, "<Status>Waiting"), waiting)).toMatchObject(ok);
    const tasks = page(
      '{tab === "a" ? <Rows rows={tasks.map((t) => ({ title: t.state }))} /> : <Grid>{tasks.map((t) => t.state)}</Grid>}',
      "const tasks = [{ state: <Status>Waiting</Status> }];",
      tab,
    );
    expect(await check(tasks, await at(tasks, "<Status>Waiting"), waiting)).toMatchObject(asks);
  });
});

describe("a page written the way the guide says", () => {
  const sourced = (entry: string, body: string) =>
    `/* page-sources\n{"sales": ${entry}}\n*/\n${page(body, "", 'const sales = useSource("sales");')}`;
  const LIVE = '"live": {"tool": "SALES_LIST", "args": {"days": 7}}, ';
  const recipes: [string, string, string, Change][] = [
    [
      "table",
      '{"snapshot": {"rows": [["Mon", 4]]}, "asOf": "2026-10-30"}',
      '<Table columns={["Day", "Total"]} rows={sales.value?.rows ?? []} />',
      ['"Mon", 4', '"Mon", 5'],
    ],
    [
      "chart",
      '{"snapshot": {"points": [{"label": "Mon", "value": 4}]}, "asOf": "2026-10-30"}',
      "<LineChart points={(sales.value?.points ?? [])} />",
      ['"value": 4', '"value": 5'],
    ],
    [
      "card",
      '{"snapshot": {"open": 4}, "asOf": "2026-10-30"}',
      '<Metrics metrics={[{label: "Open", value: String(sales.value?.open ?? "-")}]} />',
      ['"open": 4', '"open": 5'],
    ],
  ];
  it.each(recipes)("changes its own data beside a stamp: %s", async (_, entry, body, change) => {
    for (const data of [entry, entry.replace("{", `{${LIVE}`)]) {
      const source = sourced(data, `${body}<SourceStamp source={sales} />`);
      const place = await at(source, body.slice(0, 6));
      expect(await check(source, place, change)).toMatchObject(ok);
      expect(await check(source, place, ["2026-10-30", "2026-10-31"])).toMatchObject(asks);
      const shown = source.replace("The end.", "{JSON.stringify(sales.value)}");
      expect(await check(shown, place, change)).toMatchObject(asks);
    }
  });

  it("asks before the stamp gets a refresh button or shows another tool's date", async () => {
    const [, entry, body] = recipes[0]!;
    const plain = sourced(entry, `${body}<SourceStamp source={sales} />`);
    const place = await at(plain, "<Table");
    expect(await check(plain, place, ['{"snapshot"', `{${LIVE}"snapshot"`])).toMatchObject(asks);
    const live = sourced(entry.replace("{", `{${LIVE}`), `${body}<SourceStamp source={sales} />`);
    expect(await check(live, await at(live, "<Table"), ['"days": 7', '"days": 30'])).toMatchObject({
      ok: false,
      shared: ["sales.live.args.days"],
    });
    const alone = sourced(entry.replace("{", `{${LIVE}`), body);
    expect(
      await check(alone, await at(alone, "<Table"), ['"days": 7', '"days": 30']),
    ).toMatchObject(ok);
  });

  it("changes one card drawn from page data", async () => {
    const people =
      '{"snapshot": {"people": [{"name": "Ada", "role": "Lead"}, {"name": "Ben", "role": "Engineer"}]}}';
    for (const list of ["(sales.value?.people ?? [])", "(sales.value.people || [])"]) {
      const source = sourced(
        people,
        `<Grid>{${list}.map((p) => <Callout key={p.name}>{p.role}</Callout>)}</Grid>`,
      );
      const place = await at(source, "<Callout key", 1);
      expect(await check(source, place, ['"Engineer"', '"Chief"'])).toMatchObject(ok);
      expect(await check(source, place, ['"Ada"', '"Al"'])).toMatchObject(asks);
    }
  });

  const listed = (body: string, state = "") =>
    `/* page-sources\n{"deals": {"collection": "c-deals"}}\n*/\n${page(body, "", `const deals = useCollection("deals"); ${state}`)}`;
  const use = async (source: string, code: string) =>
    (await pageListUses(source, [await at(source, code)])).get("deals");
  it("does not take a list's loading state for its records", async () => {
    const TABLE = "<RecordTable list={deals} />";
    const when = listed(`{deals.status === "ready" ? ${TABLE} : null}`);
    expect(await use(when, "<RecordTable")).toBe("inside");
    const early = listed(TABLE, 'if (deals.status === "loading") return <Text>Loading</Text>;');
    expect(await use(early, "<RecordTable")).toBe("inside");
    const counted = listed(`${TABLE}<Text>{deals.records.length}</Text>`);
    expect(await use(counted, "<RecordTable")).toBe("outside");
  });

  it("counts records that a card picks as shown elsewhere", async () => {
    const card = (click: string) =>
      `<Section>{deals.records.map((r) => <button key={r.id} onClick={() => ${click}}>{deals.title(r)}</button>)}</Section>`;
    const state = "const [picked, setPicked] = useState(null);";
    const picked = listed(`${card("setPicked(r)")}{picked && <Text>{picked.id}</Text>}`, state);
    expect(await use(picked, "<Section>")).toBe("outside");
    const opened = listed(`${card("setPicked(true)")}{picked && <Text>Open</Text>}`, state);
    expect(await use(opened, "<Section>")).toBe("outside");
    const own = listed(card("window.print()"));
    expect(await use(own, "<Section>")).toBe("inside");
  });
});

describe("blocks that can be picked", () => {
  const names = async (source: string) => (await pageSourceMarks(source)).map(({ name }) => name);
  it.each([
    [
      "a helper called twice",
      "const stat = (label) => <Callout>{label}</Callout>;",
      '{stat("Open")}{stat("Closed")}',
    ],
    ["a constant used twice", "const note = <Callout>Hi</Callout>;", "{note}{note}"],
  ])("%s has a mark, and asks", async (_, top, body) => {
    const source = page(body, top);
    expect(await names(source)).toContain("Callout");
    const place = await at(source, "<Callout");
    expect(await check(source, place, ["<Callout>", '<Callout tone="info">'])).toMatchObject(asks);
  });

  it("knows the page however it is exported, and a remembered component", async () => {
    const app = page("<Callout>Hi</Callout>").replace("export default function", "function");
    const text: Change = [">Hi<", ">Hello<"];
    for (const source of [
      `${app}export { App as default };`,
      `${app}export default React.memo(App);`,
      page("<Card />", "const Card = React.memo(() => <Callout>Hi</Callout>);"),
      page(
        "<Card />",
        "const Plain = () => <Callout>Hi</Callout>;\nconst Card = memo(Plain);",
      ).replace("memo(", "React.memo("),
    ]) {
      expect(await names(source)).toContain("Callout");
      expect(await check(source, await at(source, "<Callout"), text)).toMatchObject(ok);
    }
    const twice = page("<Card /><Card />", "const Card = React.memo(() => <Callout>Hi</Callout>);");
    expect(await names(twice)).not.toContain("Callout");
    expect(await check(twice, await at(twice, "<Callout"), text)).toMatchObject(asks);
  });
});

it("changes one deep figure of an object that others read too", async () => {
  const source = page(
    "<Callout>{data.week.costs.rent}</Callout><Text>{data.week.costs.food}</Text>",
    "const data = { week: { costs: { rent: 5, food: 6 } } };",
  );
  const place = await at(source, "<Callout");
  const gone: Change[] = [
    ["rent: 5, ", ""],
    ["{data.week.costs.rent}", "None"],
  ];
  expect(await check(source, place, ...gone)).toMatchObject(ok);
  expect(await check(source, place, ["food: 6", "food: 7"])).toMatchObject({
    outside: ["data.week.costs.food"],
  });
});

describe("what the first versions allowed, and filtered and sorted lists", () => {
  const DEALS = `const deals = [
  { name: "Ada", stage: "won", value: 90 },
  { name: "Ben", stage: "open", value: 70 },
  { name: "Cy", stage: "lost", value: 60 },
  { name: "Di", stage: "won", value: 50 },
];
const byValue = (a, b) => b.value - a.value;
`;
  const card = "<Callout key={d.name}>{d.name} {d.value}</Callout>";
  const TABS = 'const [tab, setTab] = useState("a");';
  const LOW: Change = ["value: 70", "value: 7"];
  it.each<[string, string, Change]>([
    [
      "the top three",
      page(`<Grid>{[...deals].sort(byValue).slice(0, 3).map((d) => ${card})}</Grid>`, DEALS),
      LOW,
    ],
    ["the first three", page(`<Grid>{deals.slice(0, 3).map((d) => ${card})}</Grid>`, DEALS), LOW],
    [
      "a place number",
      page(
        `<Grid>{[...deals].sort(byValue).map((d, i) => <Callout key={d.name}>Place {i + 1}</Callout>)}</Grid>`,
        DEALS,
      ),
      LOW,
    ],
    [
      "one per stage",
      page(
        `<Grid>{deals.filter((d) => !seen.has(d.stage) && seen.add(d.stage)).map((d) => ${card})}</Grid>`,
        DEALS,
        "const seen = new Set();",
      ),
      ['"open"', '"won"'],
    ],
    [
      "one of two orders",
      page(
        `<Grid>{(tab === "a" ? deals : [...deals].sort(byValue)).map((d, i) => <Callout key={d.name}>Place {i + 1}</Callout>)}</Grid>`,
        DEALS,
        TABS,
      ),
      LOW,
    ],
  ])("asks: %s", async (_, source, change) => {
    expect(await check(source, await at(source, "<Callout key", 1), change)).toMatchObject(asks);
  });

  it("asks: code that draws every card, or a component in two tabs", async () => {
    const source = page(
      "<Grid>{team.map((p) => <Callout key={p.name}>{p.role}</Callout>)}</Grid>",
      TEAM,
    );
    const away: Change = ["{p.role}", "{p.role}<Status>Away</Status>"];
    expect(await check(source, await at(source, "<Callout key", 1), away)).toMatchObject(asks);
    const look: Change = ["{p.role}", "{p.role}{p.note && <Text>{p.note}</Text>}"];
    expect(await check(source, await at(source, "<Callout key", 1), look)).toMatchObject(asks);
    const tabs = page(
      '{tab === "a" ? <Costs /> : <Section><Costs /></Section>}',
      "const Costs = () => <Callout>Rent</Callout>;",
      TABS,
    );
    const net: Change = [">Rent<", ">Rent, net<"];
    expect(await check(tabs, await at(tabs, "<Costs"), net)).toMatchObject(asks);
    expect(await check(tabs, await at(tabs, "<Callout"), net)).toMatchObject(asks);
  });

  it("asks: a condition or a component that goes with the block, or gets a new value", async () => {
    const tab = page('{tab === "a" && <Section>Hi</Section>}', "", TABS);
    const bare: Change = ['{tab === "a" && <Section>Hi</Section>}', "<Section>Hi</Section>"];
    expect(await check(tab, await at(tab, "<Section"), bare)).toMatchObject(asks);
    const total = page(
      "<Costs rent={1200} onTotal={setTotal} /><Text>{total}</Text>",
      "function Costs({ rent, onTotal }) { useEffect(() => onTotal(rent * 12)); return <Callout>{rent}</Callout>; }",
      "const [total, setTotal] = useState(0);",
    );
    const place = await at(total, "<Callout");
    expect(
      await check(total, place, ["<Costs rent={1200} onTotal={setTotal} />", ""]),
    ).toMatchObject(asks);
    expect(await check(total, place, ["{1200}", "{1300}"])).toMatchObject(asks);
  });

  it("takes a list handed to a component used once, under a name or with its props", async () => {
    const cards = (list: string) =>
      `<Grid>{${list}.map((p) => <Callout key={p.name}>{p.role}</Callout>)}</Grid>`;
    const LEAD: Change = ['"Engineer"', '"Lead"'];
    const of = (component: string, body = "<People people={team} />") =>
      page(body, `${TEAM}${component}`);
    const cases: [string, object][] = [
      [of(`const People = (props) => ${cards("props.people")};`), ok],
      [of(`const People = ({ people }) => <>${cards("people")}<b>{people.length}</b></>;`), asks],
      [
        of(`const People = (props) => <>${cards("props.people")}<b>{props.people.length}</b></>;`),
        asks,
      ],
      [
        of(
          `const People = ({ people }) => ${cards("people")};`,
          `<People people={team} />${NAMES}`,
        ),
        asks,
      ],
      [
        of(
          `const People = ({ people }) => ${cards("people")};`,
          "<People people={[...team].sort()} />",
        ),
        asks,
      ],
      [
        of(
          `const People = ({ people }) => ${cards("people")};`,
          "<People {...{ people: team }} />",
        ),
        asks,
      ],
    ];
    for (const [source, expected] of cases)
      expect(await check(source, await at(source, "<Callout key", 1), LEAD)).toMatchObject(
        expected,
      );
  });
});

describe("what a block shares by a written name, which only the note to the bot covers", () => {
  it.each<[string, string, string, Change]>([
    [
      "the values of a control",
      page(
        '<Segmented options={["week", "month"]} value={period} onChange={setPeriod} /><Text>{data[period]}</Text>',
        "const data = { week: 1, month: 2 };",
        'const [period, setPeriod] = useState("week");',
      ),
      "<Segmented",
      ['["week", "month"]', '["Week", "Month"]'],
    ],
    [
      "a heading that a link points to",
      page(
        '<TableOfContents items={[{ label: "Costs", id: "Costs" }]} /><Section heading="Costs">Rent</Section>',
      ),
      "<Section",
      ['heading="Costs"', 'heading="Spending"'],
    ],
    [
      "a saved key",
      page(
        "<Guests /><Food />",
        'const Guests = () => { const [n, setN] = usePageState("guests", 2); return <button onClick={() => setN(n + 1)}>{n}</button>; };\nconst Food = () => { const [n] = usePageState("guests", 2); return <Text>{n} meals</Text>; };',
      ),
      "<Guests",
      ['[n, setN] = usePageState("guests", 2)', '[n, setN] = usePageState("party", 4)'],
    ],
    [
      "a ref",
      page(
        "<button onClick={() => box.current?.scrollIntoView()}>Go</button><div ref={box}>Here</div>",
        "",
        "const box = useRef(null);",
      ),
      "<div",
      ["<div ref={box}>", "<div>"],
    ],
    [
      "the id of a gradient",
      page(
        '<svg><linearGradient id="one" /><rect fill="url(#one)" /></svg><svg width={9}><linearGradient id="two" /><rect fill="url(#two)" /></svg>',
      ),
      "<svg width",
      ['id="two"', 'id="one"'],
    ],
  ])("takes %s", async (_, source, code, change) => {
    expect(await check(source, await at(source, code), change)).toMatchObject(ok);
  });
});

it("asks before a list inside a larger object is sorted where it stands", async () => {
  const source = page(
    "<Table rows={data.team} /><Text>{data.goal}</Text>",
    "const data = { team: [3, 1], goal: 5 };",
  );
  const place = await at(source, "<Table");
  expect(await check(source, place, ["{data.team}", "{data.team.sort()}"])).toMatchObject(asks);
  expect(await check(source, place, ["{data.team}", "{[...data.team].sort()}"])).toMatchObject(ok);
});
