import { describe, expect, it } from "vitest";
import { PAGE_KIT_GUIDE } from "./guide.prompt.js";
import { checkPageEdit, followPageSpots, pageListUses, pageSpotValues } from "./page-edit.js";
import { markPageSource, pageSourceMarks } from "./page-marks.js";
import type { PagePlace } from "./page-open.js";
import { readPageTree } from "./page-source.js";
import { checkPageSource } from "./validate.js";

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
const LEAD: Change = ['"Engineer"', '"Chief"'];
const PICKED = "const [picked, setPicked] = useState(null);";
const SHOWN = "<Text>{picked}</Text>";

type Change = [find: string, replace: string];
async function at(source: string, code: string, card?: number): Promise<PagePlace> {
  const { elements } = (await readPageTree(source))!;
  const { start, end } = elements.find((item) => source.startsWith(code, item.start!))!;
  if (card === undefined) return { start: start!, end: end! };
  const marks = await pageSourceMarks(source);
  const copy = marks.find((mark) => mark.start === start)?.copies?.[card];
  return { start: start!, end: end!, repeat: card, ...(copy ? { copy } : {}) };
}
async function check(source: string, place: PagePlace, ...changes: Change[]) {
  const after = changes.reduce((code, [find, replace]) => {
    expect(code.split(find), find).toHaveLength(2);
    return code.replace(find, () => replace);
  }, source);
  expect(checkPageSource(after)).toMatchObject({ ok: true });
  return checkPageEdit(source, after, [place]);
}
const ok = { ok: true };
const asks = { ok: false };

describe("a page always opens", () => {
  const CIRCLES: [string, string][] = [
    [
      "a helper that calls itself",
      "const branch = (n) => <div><Text>{n.name}</Text>{n.kids.map((k) => branch(k))}</div>;",
    ],
    [
      "a helper given to a list of its own",
      "const branch = (n) => <div><Text>{n.name}</Text>{n.kids.map(branch)}</div>;",
    ],
    [
      "two helpers that call each other",
      "const odd = (n) => <div>{n && even(n - 1)}</div>;\nconst even = (n) => <div>{n && odd(n - 1)}</div>;",
    ],
    [
      "a component that draws itself",
      "const Branch = ({ n }) => <div>{n > 0 && <Branch n={n - 1} />}</div>;",
    ],
  ];
  it.each(CIRCLES)("marks a page with %s that nothing uses", async (_, top) => {
    const source = page("<Text>Hi</Text>", top);
    expect((await pageSourceMarks(source)).length).toBeGreaterThan(3);
    const place = await at(source, "<Text>Hi");
    expect(await check(source, place, [">Hi<", ">Hello<"])).toMatchObject(ok);
    expect(await check(source, place, ["The end.", "Bye."])).toMatchObject(asks);
  });

  it("asks when the check itself fails", async () => {
    const source = page(
      "<Table rows={sorted()} />",
      `${TEAM}const sorted = () => { const team = team.sort(); return team; };`,
    );
    const place = await at(source, "<Table");
    const after = source.replace("sorted()} />", "sorted()} wide />");
    expect(await checkPageEdit(source, after, [place])).toEqual({
      ok: false,
      shared: [],
      outside: [],
    });
  });

  it("stops a walk that takes too long: the page has no marks, and a save asks", async () => {
    // Each component draws the one before it, so every block asks its way through all of them.
    const links = Array.from(
      { length: 800 },
      (_, i) =>
        `const C${i} = () => <Section><Text>Hi ${i}</Text>${i ? `<C${i - 1} />` : ""}</Section>;`,
    );
    const source = page("<C799 />", links.join("\n"));
    expect(await markPageSource(source)).toBeNull();
    expect(await pageSourceMarks(source)).toEqual([]);
    const place = await at(source, "<Text>Hi 5<");
    // Someone else changed the page, so the place has to be looked for among all marks.
    const other = source.replace("The end.", "An end.");
    const spots = await followPageSpots([source, other], [place]);
    expect(spots).toHaveLength(1);
    const after = other.replace("Hi 5<", "Hello<");
    expect(await checkPageEdit(other, after, spots)).toMatchObject(asks);
  });
});

describe("what leaves open code by a change in place", () => {
  const SORT = "(a, b) => b.years - a.years";
  it.each<[string, string, string, Change]>([
    [
      "a total added up while drawing",
      page(
        "<Table rows={costs.map((c) => { total += c.cost; return [c.cost]; })} /><Text>Total {total}</Text>",
        "let total = 0;\nconst costs = [{ cost: 1200 }, { cost: 300 }];",
      ),
      "<Table",
      ["1200", "1300"],
    ],
    [
      "the order a sort goes by",
      page(
        `<Table rows={team.sort(byOrder).map((p) => [p.name])} />${NAMES}`,
        `${TEAM}const byOrder = (a, b) => a.name.localeCompare(b.name);`,
      ),
      "<Table",
      ["a.name.localeCompare(b.name)", "b.years - a.years"],
    ],
    [
      "a condition around it",
      page(
        `<Table rows={(on ? team.sort(${SORT}) : team).map((p) => [p.name])} />${NAMES}`,
        TEAM,
        "const [on] = useState(false);",
      ),
      "<Table",
      [`(on ? team.sort(${SORT}) : team)`, `team.sort(${SORT})`],
    ],
    [
      "out of a button into the drawing",
      page(
        `<Section><button onClick={() => team.reverse()}>Turn</button><Text>Hi</Text></Section>${NAMES}`,
        TEAM,
      ),
      "<Section",
      [
        "<button onClick={() => team.reverse()}>Turn</button><Text>Hi</Text>",
        "<button>Turn</button><Text>{(() => team.reverse())().length}</Text>",
      ],
    ],
    [
      "a counter in a component used twice",
      page(
        '<Figure label="One" /><Figure label="Two" />',
        "let figure = 0;\nconst Figure = ({ label }) => { figure += 1; return <Callout>Figure {figure} {label}</Callout>; };",
      ),
      "<Figure",
      ['<Figure label="One" />', ""],
    ],
    [
      "a copy that is none any more",
      page(
        `<Table rows={(() => { const own = copyOf(team); own.sort(); return own; })()} />${NAMES}`,
        `${TEAM}function copyOf(list) { return [...list]; }`,
      ),
      "<Table",
      ["return [...list]", "return list"],
    ],
    [
      "a helper in an object",
      page(
        `<Table rows={team} />${NAMES}<Text>{tools.byYears([...team]).length}</Text>`,
        `${TEAM}const tools = { byYears: (list) => list.sort(${SORT}) };`,
      ),
      "<Table",
      ["rows={team}", "rows={tools.byYears(team)}"],
    ],
    [
      "a helper named like a list method",
      page(
        `<Table rows={filter(team)} />${NAMES}`,
        `${TEAM}const filter = (list) => (list.length > 9 ? [] : list);`,
      ),
      "<Table",
      ["{filter(team)}", `{filter(team).sort(${SORT})}`],
    ],
    [
      "a constant that nothing reads any more",
      page("<Table rows={rows} />" + NAMES, `${TEAM}const rows = [...team];`),
      "<Table",
      ["rows={rows}", "rows={team}"],
    ],
  ])("asks: %s", async (name, source, code, change) => {
    const changes: Change[] = name.startsWith("a constant")
      ? [change, ["[...team]", `team.sort(${SORT})`]]
      : [change];
    expect(await check(source, await at(source, code), ...changes)).toMatchObject(asks);
  });

  it.each<[string, string]>([
    [
      "grouping",
      "(() => { const by = {}; team.forEach((p) => { (by[p.role] ??= []).push(p.name); }); return Object.entries(by); })()",
    ],
    [
      "a map of lists",
      "(() => { const by = new Map(); by.set(1, []); by.get(1).push(2); return [...by]; })()",
    ],
    ["a new list that is filled", "Array(5).fill(0)"],
    ["a grid", "(() => { const m = [[0], [0]]; m[1][0] = 5; return m; })()"],
    [
      "entries copied first",
      "team.map((p) => ({ ...p })).map((p) => { p.years += 1; return [p.years]; })",
    ],
    [
      "a deep copy",
      "(() => { const copy = structuredClone(team); copy[0].years = 10; return copy; })()",
    ],
    [
      "a list given anew",
      "(() => { let rows = [...team]; rows = rows.slice(0, 2); rows.push(1); return rows; })()",
    ],
    ["a timer", "(() => { window.setTimeout(() => {}, 1); return team; })()"],
    ["the look of a button", "team} onClick={(e) => { e.currentTarget.style.opacity = 0.5; }"],
    ["a scroll", "team} onClick={() => { document.body.scrollTop = 0; }"],
    [
      "a drawing",
      '(() => { const pen = document.createElement("canvas").getContext("2d"); pen.fillStyle = "red"; return team; })()',
    ],
  ])("asks without saying that something else changes: %s", async (_, code) => {
    const source = page(`<Table rows={team} />${NAMES}`, TEAM);
    const result = await check(source, await at(source, "<Table"), [
      "rows={team}",
      `rows={${code}}`,
    ]);
    expect(result).toMatchObject({ ok: false, inPlace: [expect.any(String)], outside: [] });
  });

  it("asks when an effect sends a figure up, and not for a handler or an own effect", async () => {
    const of = (body: string, use = "<Costs rent={1200} onTotal={setTotal} />") =>
      page(
        `${use}<Text>{total}</Text>`,
        `function Costs({ rent, onTotal }) { const [n, setN] = useState(0); ${body} return <Callout>{rent}{n}</Callout>; }`,
        "const [total, setTotal] = useState(0);",
      );
    const rent: Change = ["{1200}", "{1300}"];
    const run = async (source: string) => check(source, await at(source, "<Costs"), rent);
    expect(await run(of("useEffect(() => onTotal(rent * 12), [rent]);"))).toMatchObject(asks);
    expect(
      await run(of("useEffect(() => { const send = () => onTotal(rent); send(); });")),
    ).toMatchObject(asks);
    expect(await run(of("useEffect(() => setN(rent), [rent]);"))).toMatchObject(ok);
    expect(await run(of("useEffect(() => { document.title; rent.toFixed(2); });"))).toMatchObject(
      ok,
    );
    expect(await run(of("const go = () => onTotal(rent);"))).toMatchObject(ok);
    const props = page(
      "<Costs rent={1200} onTotal={setTotal} /><Text>{total}</Text>",
      "function Costs(props) { useEffect(() => props.onTotal(props.rent)); return <Callout>{props.rent}</Callout>; }",
      "const [total, setTotal] = useState(0);",
    );
    expect(await run(props)).toMatchObject(asks);
  });
});

describe("what a card hands on", () => {
  const card = (inner: string, rest = SHOWN, top = "", state = PICKED, props = "") =>
    page(
      `<Grid>{team.map((p) => <Callout key={p.name}${props}>${inner}{p.role}</Callout>)}</Grid>${rest}`,
      `${TEAM}${top}`,
      state,
    );
  const run = async (source: string) => check(source, await at(source, "<Callout key", 1), LEAD);
  it.each([
    [
      "through the event",
      card(
        "<button data-role={p.role} onClick={(e) => setPicked(e.currentTarget.dataset.role)}>x</button>",
      ),
    ],
    ["through a control", card("<Segmented options={[p.role]} onChange={(v) => setPicked(v)} />")],
    ["with the setter itself", card("<Segmented options={[p.role]} onChange={setPicked} />")],
    [
      "through the page's own hook",
      card(
        "<button onClick={() => detail.open(p)}>x</button>",
        "<Text>{detail.role}</Text>",
        'const useDetail = () => { const [one, open] = useState({ role: "" }); return { ...one, open }; };',
        "const detail = useDetail();",
      ),
    ],
    [
      "through a part of that hook",
      card(
        "<Button onPick={pick} />",
        SHOWN,
        "const usePick = () => { const [picked, pick] = useState(null); return { picked, pick }; };",
        "const { picked, pick } = usePick();",
      ),
    ],
    [
      "through a remembered object",
      card(
        "<button onClick={() => actions.pick(p)}>x</button>",
        SHOWN,
        "",
        `${PICKED} const actions = useMemo(() => ({ pick: setPicked }), []);`,
      ),
    ],
    [
      "through state that is not taken apart",
      card(
        "<button onClick={() => note[1](p.role)}>x</button>",
        "<Text>{note[0]}</Text>",
        "",
        'const note = useState("");',
      ),
    ],
    [
      "into a box on the page",
      card(
        "<button onClick={() => box.current.append(p.role)}>x</button>",
        "<div ref={box} />",
        "",
        "const box = useRef(null);",
      ),
    ],
    ["its own name", card("<button onClick={() => setPicked(p.name)}>x</button>")],
    [
      "a fixed word",
      card(
        '<button onClick={() => show("details")}>x</button>',
        SHOWN,
        "",
        `${PICKED} const show = (what) => setPicked(what);`,
      ),
    ],
  ])("asks: %s", async (_, source) => {
    expect(await run(source)).toMatchObject({ ok: false, copies: "unknown" });
  });

  it("passes when it only reads something of the component", async () => {
    const tones = 'const tones = { Ben: "info" };';
    expect(await run(card("", "", "", tones, " tone={tones[p.name]}"))).toMatchObject(ok);
    expect(await run(card("<button onClick={() => window.print()}>x</button>"))).toMatchObject(ok);
  });
});

describe("records a commented part hands on", () => {
  const listed = (body: string, rest: string, state = "", top = "") =>
    `/* page-sources\n{"deals": {"collection": "c-deals"}}\n*/\n${page(`${body}${rest}`, top, `const deals = useCollection("deals"); ${state}`)}`;
  const LAST = "const [last, setLast] = useState(null);";
  const ELSE = "<Text>{last && last.values.name}</Text>";
  it.each([
    [
      "a form's record",
      listed("<RecordForm list={deals} onSaved={(r) => setLast(r)} />", ELSE, LAST),
    ],
    ["a form's setter", listed("<RecordForm list={deals} onSaved={setLast} />", ELSE, LAST)],
    [
      "the opened row",
      listed(
        "<Table rows={deals.records} onOpen={(i) => setLast(deals.records[i])} />",
        ELSE,
        LAST,
      ),
    ],
    ["the first one", listed("<Button onClick={() => setLast(deals.records[0])} />", ELSE, LAST)],
    [
      "a count sent up",
      listed(
        "<Deals list={deals} onCount={setLast} />",
        "<Text>{last}</Text>",
        LAST,
        "const Deals = ({ list, onCount }) => { useEffect(() => onCount(list.records.length)); return <Text>{list.records.length}</Text>; };",
      ),
    ],
    [
      "a total added up",
      listed(
        "<Table rows={deals.records.map((r) => { total += r.values.amount; return [r.id]; })} />",
        "<Text>{total}</Text>",
        "",
        "let total = 0;",
      ),
    ],
    [
      "names collected",
      listed(
        "<Table rows={deals.records.map((r) => { names.push(r.id); return [r.id]; })} />",
        "<Text>{names.length}</Text>",
        "",
        "const names = [];",
      ),
    ],
  ])("asks: %s", async (_, source) => {
    const code = /<(RecordForm|Table|Button|Deals)/.exec(
      source.slice(source.indexOf("return (\n")),
    )![0];
    expect((await pageListUses(source, [await at(source, code)])).get("deals")).toBe("outside");
  });
  it("keeps its records open when what it hands on stays inside", async () => {
    const own = listed(
      `<Section><RecordForm list={deals} onSaved={setLast} />${ELSE}</Section>`,
      "",
      LAST,
    );
    expect((await pageListUses(own, [await at(own, "<Section")])).get("deals")).toBe("inside");
  });
});

describe("a block that is given to a call or to a component of the page", () => {
  const TWICE =
    "const Twice = ({ children }) => <><Section>{children}</Section><Section>{children}</Section></>;";
  const RENT: Change = [">Rent<", ">Costs<"];
  it.each<[string, string, Change]>([
    ["drawn twice as children", page("<Twice><Callout>Rent</Callout></Twice>", TWICE), RENT],
    [
      "in one section for each tab",
      page(
        "<Tabs><Callout>Rent</Callout></Tabs>",
        'const Tabs = ({ children }) => { const [tab] = useState("a"); return tab === "a" ? <Section>{children}</Section> : <Grid>{children}</Grid>; };',
      ),
      RENT,
    ],
    [
      "drawn twice as a note",
      page(
        "<Panel note={<Callout>Rent</Callout>} />",
        "const Panel = ({ note }) => <><Section>{note}</Section>{note}</>;",
      ),
      RENT,
    ],
    [
      "in a list that is drawn twice",
      page(
        "<Board items={items} />",
        "const items = [{ state: <Callout>Rent</Callout> }];\nconst Board = ({ items }) => <>{items.map((t) => t.state)}{items.map((t) => t.state)}</>;",
      ),
      RENT,
    ],
    [
      "in a list made twice as long",
      page(
        "<Grid>{items.flatMap((t) => [t.state, t.state])}</Grid>",
        "const items = [{ state: <Callout>Rent</Callout> }];",
      ),
      RENT,
    ],
    [
      "removed from what a helper is given",
      page(
        '{line(<Callout>Rent</Callout>, "$12,400")}',
        "const line = (what, sum) => <Text>{what} is {sum}</Text>;",
      ),
      ["<Callout>Rent</Callout>, ", ""],
    ],
    [
      "with a figure slipped in after it",
      page(
        '{line(<Callout>Rent</Callout>, "$12,400")}',
        "const line = (what, sum) => <Text>{what} is {sum}</Text>;",
      ),
      ["</Callout>, ", '</Callout>, "$99", '],
    ],
    [
      "removed with its fragment",
      page(
        '{line(<><Callout>Rent</Callout></>, "$12,400")}',
        "const line = (what, sum) => <Text>{what} is {sum}</Text>;",
      ),
      ["<><Callout>Rent</Callout></>, ", ""],
    ],
  ])("asks: %s", async (_, source, change) => {
    expect(await check(source, await at(source, "<Callout"), change)).toMatchObject(asks);
  });

  it("asks for a card among such children, and passes for the wrapper and a kit block", async () => {
    const cards = page(
      `<Twice>{team.map((p) => <Callout key={p.name}>{p.role}</Callout>)}</Twice>`,
      `${TEAM}${TWICE}`,
    );
    expect(await check(cards, await at(cards, "<Callout key", 1), LEAD)).toMatchObject(asks);
    const wrapper = page("<Twice><Callout>Rent</Callout></Twice>", TWICE);
    expect(await check(wrapper, await at(wrapper, "<Twice"), RENT)).toMatchObject(ok);
    const kit = page("<Section actions={<Status>Rent</Status>}>Hi</Section>");
    expect(await check(kit, await at(kit, "<Status"), RENT)).toMatchObject(ok);
  });
});

describe("the reason is true for one card", () => {
  it("says that its own data cannot be told apart", async () => {
    const numbered = page(
      "<Grid>{team.map((p, i) => <Callout key={p.name}>{i + 1}. {p.role}</Callout>)}</Grid>",
      TEAM,
    );
    expect(await check(numbered, await at(numbered, "<Callout key", 1), LEAD)).toMatchObject({
      copies: "unknown",
    });
    const lines = page(
      '{line("Rent")}{line("Food")}',
      "const line = (what) => <Callout>{what}</Callout>;",
    );
    expect(await check(lines, await at(lines, "<Callout"), ['"Food"', '"Drinks"'])).toMatchObject({
      copies: "unknown",
    });
  });
});

it("asks before it changes, removes or adds page data that nothing reads", async () => {
  const data = (rest: string) => `/* page-sources\n{"spare": {"snapshot": 5}${rest}}\n*/\n`;
  const source = data("") + page("<Callout>Rent</Callout>");
  const place = await at(source, "<Callout");
  const spare = '"spare": {"snapshot": 5}';
  for (const now of ['"spare": {"snapshot": 6}', "", `${spare}, "new": {"snapshot": 1}`]) {
    const result = await check(source, place, [spare, now]);
    expect(result, now).toMatchObject({ ok: false, shared: [] });
    expect((result as { outside: string[] }).outside.join(), now).toMatch(
      now.includes("new") ? /new|spare/ : /spare/,
    );
  }
});

describe("the guide's own pages", () => {
  const example = PAGE_KIT_GUIDE.slice(
    PAGE_KIT_GUIDE.indexOf("## Example\n") + "## Example\n".length,
  );
  it.each<[string, Change, object]>([
    ["<Metrics", ["$12,400", "$12,500"], ok],
    ["<Metrics", ['users: "1,640"', 'users: "1,650"'], ok],
    ["<Metrics", ["[42, 51,", "[43, 51,"], asks],
    ["<LineChart", ["[42, 51,", "[43, 51,"], ok],
    ["<LineChart", ['"Mon", "Tue"', '"Monday", "Tue"'], ok],
    ["<LineChart", ["$48,900", "$1"], asks],
    ["<Segmented", ['label: "This week"', 'label: "Week"'], ok],
    ["<Checklist", ["Shipped Tuesday", "Shipped Monday"], ok],
    ["<Properties", ['value: "Finance"', 'value: "Sales"'], ok],
  ])("changes only what the commented block shows: %s %s", async (code, change, expected) => {
    expect(checkPageSource(example)).toMatchObject(ok);
    expect(await check(example, await at(example, code), change)).toMatchObject(expected);
  });

  it("reads a field of every period, and all of it when a period is handed on", async () => {
    const of = (rest: string) =>
      page(
        `<Callout>{d.sales}</Callout><Text>{data[period].${rest}</Text>`,
        "const data = { week: { sales: 5, rows: 6 }, month: { sales: 7, rows: 8 } };",
        'const [period] = useState("week"); const d = data[period];',
      );
    const sales: Change = ["sales: 7", "sales: 9"];
    const run = async (source: string) => check(source, await at(source, "<Callout"), sales);
    expect(await run(of("rows}"))).toMatchObject(ok);
    expect(await run(of("sales}"))).toMatchObject({ shared: ["data.month.sales"] });
    const whole = of("rows}").replace("{data[period].rows}", "{JSON.stringify(data[period])}");
    expect(await run(whole)).toMatchObject(asks);
    expect(await run(of("rows}").replace("The end.", "{Object.values(d)}"))).toMatchObject(asks);
  });

  it("reads a source that may be empty, and leaves early without it", async () => {
    const of = (state: string, live = "") =>
      `/* page-sources\n{"sales": {${live}"snapshot": {"open": 4, "rows": [["Mon", 4]]}, "asOf": "2026-10-30"}}\n*/\n${page("<Callout>{v.open}</Callout><Table rows={v.rows} /><SourceStamp source={sales} />", "", `const sales = useSource("sales"); ${state}`)}`;
    const live = '"live": {"tool": "SALES_LIST", "args": {}}, ';
    for (const state of [
      "const v = sales.value ?? {};",
      "if (!sales.value) return <Text>Nothing yet</Text>; const v = sales.value;",
    ])
      for (const source of [of(state), of(state, live)]) {
        const place = await at(source, "<Callout>");
        expect(await check(source, place, ['"open": 4', '"open": 5'])).toMatchObject(ok);
        expect(await check(source, place, ['["Mon", 4]', '["Mon", 5]'])).toMatchObject(asks);
        const gone: Change = ['{"open": 4, "rows": [["Mon", 4]]}', "null"];
        expect(await check(source, place, gone)).toMatchObject(asks);
      }
  });

  it("takes what a hook of the page is given for more than something to watch", async () => {
    const of = (hook: string, top = "") =>
      page(
        "<Callout>{data.rent}</Callout><Text>{sum}</Text>",
        `const data = { rent: 5 };\n${top}`,
        `const sum = ${hook};`,
      );
    const rent: Change = ["rent: 5", "rent: 6"];
    const own = of("useSum(0, [data.rent])", "const useSum = (from, all) => from + all[0];");
    expect(await check(own, await at(own, "<Callout"), rent)).toMatchObject(asks);
    const memo = of("useMemo(() => 7, [data.rent])");
    expect(await check(memo, await at(memo, "<Callout"), rent)).toMatchObject(ok);
  });

  it("asks for a figure that a Home Screen widget shows too", async () => {
    const source = `/* page-sources\n{"sales": {"snapshot": {"count": 43}, "widget": {"layout": "metrics", "fields": [{"label": "Demos", "path": ["count"]}]}}}\n*/\n${page("<Callout>{sales.value.count}</Callout>", "", 'const sales = useSource("sales");')}`;
    expect(
      await check(source, await at(source, "<Callout"), ['"count": 43', '"count": 44']),
    ).toMatchObject(asks);
  });
});

it("tells the bot nothing about a page it cannot read", async () => {
  expect(await pageSpotValues("<", [{ start: 0, end: 1 }])).toEqual({
    own: [],
    entries: new Map(),
  });
});
