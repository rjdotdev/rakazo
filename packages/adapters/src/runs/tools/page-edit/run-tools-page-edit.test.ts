import type { PageEditBlock, PageVisibility } from "@rakazo/contracts";
import { PAGE_EDIT_ASK, pageEditNote } from "@rakazo/core";
import { pageSourceMarks } from "@rakazo/page-kit/page-marks";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../../assembly/run-context.js";
import { collectionTools } from "../run-tools-collections.js";
import { holdSharedPageSave, pageTools } from "../run-tools-pages.js";
import * as prompts from "./run-tools-page-edit.prompt.js";
import { pageEditListProblem } from "./run-tools-page-edit-lists.js";

const SOURCE = `const App = () => (
  <Page title="Plan">
    <Text>Ship on Friday.</Text>
    <Text>Review on Monday.</Text>
    <Image src="image:harbour" alt="Harbour" />
    <CardGrid><ProductCard title="Quay" image="image:quay" /></CardGrid>
  </Page>
);
export default App;
`;

const spotOf = async (code: string, source = SOURCE) => {
  const { start, end, hash } = (await pageSourceMarks(source)).find((mark) =>
    source.startsWith(code, mark.start),
  )!;
  return { start, end, hash, text: code };
};

/** A turn started by comments on the page's version 1, whose saves are kept as new versions. */
async function commentTurn(
  codes: string[],
  options: {
    blocks?: unknown[];
    run?: Record<string, unknown>;
    visibility?: PageVisibility;
    versions?: string[];
    lists?: { id: string; fields: unknown }[];
    /** The versions this turn posted a card for; every save of a turn does. */
    cards?: () => number[];
    spots?: PageEditBlock["spots"];
  } = {},
) {
  const versions = [...(options.versions ?? [SOURCE])];
  const block: PageEditBlock = {
    kind: "page_edit",
    pageId: "page-1",
    version: 1,
    spots: options.spots ?? (await Promise.all(codes.map((code) => spotOf(code)))),
  };
  const blocks = options.blocks ?? [block, { kind: "text", text: "Make it Thursday" }];
  const rows = () => versions.map((source, index) => ({ version: index + 1, source }));
  const tx = {
    page: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ title: "Plan" })),
      update: vi.fn(),
    },
    pageVersion: {
      create: vi.fn(async ({ data }: { data: { source: string } }) => versions.push(data.source)),
    },
    pageImage: { findMany: vi.fn(async () => []) },
  };
  const prisma = {
    run: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "run-1"
          ? { delegatedFromRunId: null, sourceMessage: { id: "message-1", blocks } }
          : { delegatedFromRunId: "run-1", sourceMessage: { id: "card-1", blocks: [] } },
      ),
    },
    page: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        title: "Plan",
        visibility: options.visibility ?? "private",
        currentVersion: versions.length,
        versions: [{ id: "version", source: versions.at(-1)!, images: null }],
      })),
    },
    pageVersion: {
      findMany: vi.fn(async ({ where }: { where: { version: { gte: number } } }) =>
        rows().filter((row) => row.version >= where.version.gte),
      ),
    },
    collection: {
      findMany: vi.fn(async () => options.lists ?? []),
      findFirst: vi.fn(async () => options.lists?.[0] ?? null),
    },
    collectionRecord: { findFirst: vi.fn(async () => ({ collectionId: "c-tasks" })) },
    message: {
      findMany: vi.fn(async () =>
        (options.cards?.() ?? []).map((version) => ({
          id: `card-${version}`,
          blocks: [{ kind: "page", pageId: "page-1", version, title: "Plan" }],
        })),
      ),
    },
    pageReaderState: { findUnique: vi.fn(async () => null) },
    $transaction: vi.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const ctx = {
    deps: { prisma },
    run: {
      id: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      threadId: "t-1",
      botId: "bot-1",
      // A routine's refresh posts no card, which this test does not need.
      trigger: "routine",
      sourceMessageId: "message-1",
      ...options.run,
    },
    bot: { id: "bot-1" },
    thread: { groupId: null },
    context: { signal: AbortSignal.abort() },
    secrets: [],
    state: { outsideText: "" },
    trust: { loadAutoReviewPreference: async () => ({ skipApprovals: false }) },
  } as unknown as RunContext;
  const save = async (args: Record<string, unknown>) =>
    (await pageTools.save_page!(ctx, {
      args: { pageId: "page-1", ...args },
      bypassApproval: false,
      finish: (result: unknown) => result,
    } as never)) as Record<string, unknown>;
  return { ctx, save, versions };
}

const change = (find: string, replace: string) => ({ edits: [{ find, replace }] });
const refusal = (text: string) => ({ error: expect.stringContaining(text) });

it("saves a change inside the commented part, and a second one after it grew", async () => {
  const { save, versions } = await commentTurn(["<Text>Ship"]);
  expect(
    await save(change("Ship on Friday.", "Ship on Thursday, right after lunch.")),
  ).toMatchObject({ version: 2 });
  expect(await save(change("after lunch", "after the long lunch"))).toMatchObject({ version: 3 });
  expect(await save(change("Review on Monday", "Review on Tuesday"))).toMatchObject({
    ...refusal("outside the parts"),
    unchanged: true,
  });
  expect(versions).toHaveLength(3);
});

it("removes with a second save what its first one left unused, unless someone else saved too", async () => {
  const source = SOURCE.replace("const App", 'const day = "Friday";\nconst App').replace(
    "Ship on Friday.",
    "Ship on {day}.",
  );
  const turn = async (cards: number[]) =>
    commentTurn([], {
      versions: [source],
      spots: [await spotOf("<Text>Ship", source)],
      cards: () => cards,
    });
  const saves = async ({ save }: Awaited<ReturnType<typeof turn>>) => [
    await save(change("Ship on {day}.", "Ship on Monday.")),
    await save(change('const day = "Friday";\n', "")),
  ];
  expect(await saves(await turn([2]))).toMatchObject([{ version: 2 }, { version: 3 }]);
  expect(await saves(await turn([]))).toMatchObject([{ version: 2 }, refusal("day")]);
});

it("asks in the reply, never with a question card, wherever it says to ask", async () => {
  expect(PAGE_EDIT_ASK).toMatch(/in your final reply .* Never ask with ask_user/);
  const problem = { shared: [], outside: [] };
  for (const text of [
    pageEditNote({ kind: "page_edit", pageId: "page-1", version: 1, spots: [] }),
    prompts.pageEditOutside(problem),
    prompts.pageEditOutside({ ...problem, shared: ["day"] }),
    prompts.pageEditOutside({ ...problem, inPlace: ["days.sort()"] }),
    prompts.pageEditOutside({ ...problem, copies: "entry" }),
    prompts.pageEditOutside({ ...problem, copies: "unknown" }),
    prompts.pageEditSharedLists(["tasks"]),
  ])
    expect(text).toContain(PAGE_EDIT_ASK);
});

it("refuses a change outside it, whether by edits or by the whole source", async () => {
  const { save, versions } = await commentTurn(["<Text>Ship"]);
  const outside = refusal("outside the parts");
  expect(await save(change("Monday", "Tuesday"))).toMatchObject(outside);
  expect(await save({ source: SOURCE.replace("Monday", "Tuesday") })).toMatchObject(outside);
  expect(await save({ source: SOURCE.replace("Friday", "Thursday") })).toMatchObject({
    version: 2,
  });
  expect(versions).toHaveLength(2);
});

it("keeps the page's title, icon and pin, and every other page, out of reach", async () => {
  const { save, versions } = await commentTurn(["<Text>Ship"]);
  const metadata = refusal("title, icon and pin");
  expect(await save({ ...change("Friday", "Thursday"), title: "New plan" })).toMatchObject(
    metadata,
  );
  expect(await save({ icon: "rocket" })).toMatchObject(metadata);
  expect(await save({ pin: true })).toMatchObject(metadata);
  const otherPage = refusal("only that page");
  expect(await save({ pageId: "page-2", ...change("Friday", "Thursday") })).toMatchObject(
    otherPage,
  );
  expect(await save({ pageId: undefined, title: "Other", source: SOURCE })).toMatchObject(
    otherPage,
  );
  expect(versions).toHaveLength(1);
  expect(await save({ ...change("Friday", "Thursday"), title: "Plan" })).toMatchObject({
    version: 2,
  });
});

it("replaces a picture only when the commented parts alone show it", async () => {
  const { save } = await commentTurn(["<ProductCard"]);
  expect(await save({ images: { harbour: "file-1" } })).toMatchObject(
    refusal("Image harbour is also shown outside"),
  );
  // The comments allow this one, so it goes on to read the file, where this turn is stopped.
  await expect(save({ images: { quay: "file-1" } })).rejects.toThrow("aborted");
});

it("limits a helper the comment turn started in the same way", async () => {
  const { save } = await commentTurn(["<Text>Ship"], {
    run: { trigger: "helper", id: "run-2" },
  });
  expect(await save(change("Monday", "Tuesday"))).toMatchObject(refusal("outside the parts"));
});

it("saves nothing when what was commented on cannot be read", async () => {
  const unreadable = refusal("could not be read");
  const broken = await commentTurn([], { blocks: [{ kind: "page_edit", spots: "?" }] });
  expect(await broken.save(change("Friday", "Thursday"))).toMatchObject(unreadable);
  const lost = await commentTurn([], { blocks: ["?", { kind: "text", text: "Hi" }] });
  expect(await lost.save(change("Friday", "Thursday"))).toMatchObject(unreadable);
});

it("follows a part that moved before the save, and closes one that changed meanwhile", async () => {
  const moved = SOURCE.replace('title="Plan"', 'title="The plan for spring"');
  const { save } = await commentTurn(["<Text>Ship"], { versions: [SOURCE, moved] });
  expect(await save(change("Friday", "Thursday"))).toMatchObject({ version: 3 });
  const gone = await commentTurn(["<Text>Ship"], {
    versions: [SOURCE, moved.replace("Ship on Friday.", "Shipped.")],
  });
  expect(await gone.save(change("Shipped.", "Done."))).toMatchObject(
    refusal("no longer on the page"),
  );
});

it("names what a save would change outside the commented parts", async () => {
  const { save } = await commentTurn(["<Text>Ship"]);
  expect(await save(change("Monday", "Tuesday"))).toMatchObject(
    refusal("<Text>Review on Monday.</Text>"),
  );
});

it("says how to do a change in place without reaching other parts", async () => {
  const source = SOURCE.replace("const App", "const days = [3, 1];\nconst App").replace(
    "Review on Monday.",
    "{days[0]}",
  );
  const { save } = await commentTurn([], {
    versions: [source],
    spots: [await spotOf("<Text>Ship", source)],
  });
  const sorted = change("Ship on Friday.", "{days.sort().join()}");
  expect(await save(sorted)).toMatchObject(refusal("days.sort(). Nothing was saved. Make a new"));
  expect(await save(sorted)).toMatchObject(refusal("cannot be told that no other part has it"));
  const copied = change("Ship on Friday.", "{[...days].sort().join()}");
  expect(await save(copied)).toMatchObject({ version: 2 });
});

it("says how to remove a part without what holds it, and takes that", async () => {
  const block = "<Section>Rent</Section>";
  const held = SOURCE.replace("const App", `const costs = ${block};\nconst App`).replace(
    "<Text>Ship on Friday.</Text>",
    "{costs}",
  );
  const framed = SOURCE.replace("<Text>Ship on Friday.</Text>", `<>${block}</>`);
  const tries: [string, { find: string; replace: string }[]][] = [
    [
      held,
      [
        { find: `const costs = ${block};\n`, replace: "" },
        { find: "    {costs}\n", replace: "" },
      ],
    ],
    [framed, [{ find: `    <>${block}</>\n`, replace: "" }]],
  ];
  for (const [source, edits] of tries) {
    const spots = [await spotOf("<Section>", source)];
    const { save } = await commentTurn([], { versions: [source], spots });
    expect(await save({ edits })).toMatchObject(refusal("put null in place of a block to remove"));
    const instead = source === held ? "null" : "{null}";
    expect(await save(change(block, instead))).toMatchObject({ version: 2 });
  }
});

it("asks, and says only that it cannot tell, when the check fails or takes too long", async () => {
  const links = Array.from(
    { length: 800 },
    (_, i) =>
      `const C${i} = () => <Section><Text>Hi ${i}</Text>${i ? `<C${i - 1} />` : ""}</Section>;`,
  );
  const long = SOURCE.replace("const App", `${links.join("\n")}\nconst App`).replace(
    "<Text>Ship",
    "<C799 /><Text>Ship",
  );
  const broken = SOURCE.replace(
    "const App",
    "const sorted = () => { const team = team.sort(); return team; };\nconst App",
  ).replace("Ship on Friday.", "{sorted().length}");
  for (const source of [long, broken]) {
    const start = source.lastIndexOf("<Text>", source.indexOf("<Text>Review") - 1);
    const end = source.indexOf("</Text>", start) + "</Text>".length;
    const spot = { start, end, hash: "deadbeef", text: "Ship" };
    const later = source.replace("Monday", "Tuesday");
    const versions = source === long ? [source, later] : [source];
    const { save } = await commentTurn([], { versions, spots: [spot] });
    const result = await save(change("Quay", "Pier"));
    expect(result).toMatchObject(refusal("It cannot be told that this changes nothing outside"));
    expect(await save({})).toMatchObject({ commentedSpots: [{ comment: 1 }] });
  }
});

const CARDS = `const team = [
  { name: "Ana", role: "Lead" },
  { name: "Ben", role: "Engineer" },
];
export default function App() {
  return (
    <Page title="Team">
      <Grid>{team.map((person) => <Callout key={person.name}>{person.role}</Callout>)}</Grid>
    </Page>
  );
}
`;

it("names the entry of a commented card only when a page read gives it", async () => {
  const turnOn = async (source: string) => {
    const mark = (await pageSourceMarks(source)).find((item) => item.name === "Callout")!;
    const { start, end, hash, copies } = mark;
    const copy = copies?.[1];
    const spot = { start, end, hash, repeat: 1, ...(copy ? { copy } : {}), text: "Engineer" };
    return commentTurn([], { versions: [source], spots: [spot] });
  };
  const recolour = change("<Callout key", '<Callout tone="info" key');
  const known = await turnOn(CARDS);
  expect(await known.save({})).toMatchObject({
    commentedSpots: [{ comment: 1, copy: 2, listEntry: '{ name: "Ben", role: "Engineer" }' }],
  });
  expect(await known.save(recolour)).toMatchObject(refusal("change its listEntry"));
  expect(await known.save(change('"Engineer"', '"Lead"'))).toMatchObject({ version: 2 });

  const unknown = await turnOn(CARDS.replace("team.map", "[...team, ...team].map"));
  const { commentedSpots } = await unknown.save({});
  expect(commentedSpots).toEqual([expect.not.objectContaining({ listEntry: expect.anything() })]);
  expect(await unknown.save(recolour)).toMatchObject({
    error: expect.not.stringContaining("listEntry"),
  });
});

it("shows the code of each commented part when the page is read, as outside content", async () => {
  const { ctx, save } = await commentTurn(["<Text>Review", "<Text>Ship"]);
  const review = { comment: 1, text: "<Text>Review", code: "<Text>Review on Monday.</Text>" };
  expect(await save({})).toMatchObject({
    source: SOURCE,
    commentedSpots: [
      review,
      { comment: 2, text: "<Text>Ship", code: "<Text>Ship on Friday.</Text>" },
    ],
  });
  expect(ctx.state.outsideText.toLowerCase()).toContain("ship on friday");

  // Once the page changed, each comment keeps its number, and one without its part says so.
  const changed = SOURCE.replace("Ship on Friday.", "Shipped.").replace("Plan", "New plan");
  const later = await commentTurn(["<Text>Review", "<Text>Ship"], { versions: [SOURCE, changed] });
  expect(await later.save({})).toMatchObject({
    commentedSpots: [review, { comment: 2, text: "<Text>Ship", gone: true }],
  });

  // After a save of its own that changed two parts in a row, each still has its own code.
  const own = SOURCE.replace("Friday", "Thursday").replace("Monday", "Tuesday");
  const saved = await commentTurn(["<Text>Ship", "<Text>Review"], { versions: [SOURCE, own] });
  expect(await saved.save({})).toMatchObject({
    commentedSpots: [
      { comment: 1, code: "<Text>Ship on Thursday.</Text>" },
      { comment: 2, code: "<Text>Review on Tuesday.</Text>" },
    ],
  });

  const long = SOURCE.replace("Ship on Friday.", "Ship it. ".repeat(500));
  const { start, end, hash } = (await pageSourceMarks(long)).find((mark) =>
    long.startsWith("<Text>Ship", mark.start),
  )!;
  const { save: read } = await commentTurn([], {
    versions: [long],
    spots: [{ start, end, hash, text: "Ship it." }],
  });
  const [spot] = (await read({})).commentedSpots as { code: string }[];
  expect(spot!.code).toHaveLength(3_001);
});

const LISTS = `/* page-sources
{"tasks": {"collection": "c-tasks"}, "people": {"collection": "c-people"}, "notes": {"collection": "c-notes"}}
*/
const App = () => {
  const tasks = useCollection("tasks");
  return (
    <Page title="Plan">
      <RecordTable items={tasks} />
      <Text>Mine</Text>
    </Page>
  );
};
export default App;
`;
const field = (id: string, targetCollectionId?: string) => ({
  id,
  name: id,
  type: targetCollectionId ? "relation" : "text",
  ...(targetCollectionId ? { targetCollectionId } : {}),
});
const RECORDS = [
  { id: "c-tasks", fields: [field("title"), field("owner", "c-people")] },
  { id: "c-people", fields: [field("name")] },
  { id: "c-notes", fields: [field("name")] },
];

describe("lists in a turn that answers comments", () => {
  const turn = async (code: string, source = LISTS, versions = [source]) =>
    (await commentTurn([], { versions, lists: RECORDS, spots: [await spotOf(code, source)] })).ctx;
  const closed = (name: string) =>
    expect.stringContaining(`only the commented parts use ${name}, so`);

  it("closes a list that another part of the page shows, and those it links to", async () => {
    const text = await turn("<Text>Mine");
    expect(await pageEditListProblem(text, "c-tasks")).toEqual(closed("tasks"));
    expect(await pageEditListProblem(text, "c-people")).toEqual(closed("people"));
    const table = await turn("<RecordTable");
    expect(await pageEditListProblem(table, "c-tasks")).toBeUndefined();
    expect(await pageEditListProblem(table, "c-people")).toBeUndefined();
  });

  it("closes a list the commented part links to when another part shows it too", async () => {
    const both = LISTS.replace(
      "<Text>Mine</Text>",
      '<Text>{useCollection("people").length}</Text>',
    );
    const table = await turn("<RecordTable", both);
    expect(await pageEditListProblem(table, "c-tasks")).toBeUndefined();
    expect(await pageEditListProblem(table, "c-people")).toEqual(closed("people"));
  });

  it("follows only the links the page shows", async () => {
    const hidden = LISTS.replace('"c-tasks"}', '"c-tasks", "fields": ["title"]}');
    // Nothing shows it now, which cannot be told from a use that was missed.
    expect(await pageEditListProblem(await turn("<RecordTable", hidden), "c-people")).toEqual(
      closed("people"),
    );
  });

  it("leaves lists the page does not declare alone, and closes one that nothing reads", async () => {
    const table = await turn("<RecordTable");
    expect(await pageEditListProblem(table, "c-other")).toBeUndefined();
    expect(await pageEditListProblem(table, "c-notes")).toEqual(closed("notes"));
  });

  it("closes every list when an id is worked out, or the commented part is gone", async () => {
    const dynamic = LISTS.replace('useCollection("tasks")', 'useCollection(["tasks"][0])');
    const text = await turn("<Text>Mine", dynamic);
    expect(await pageEditListProblem(text, "c-tasks")).toEqual(closed("tasks"));
    expect(await pageEditListProblem(text, "c-notes")).toEqual(closed("notes"));
    const without = LISTS.replace("      <RecordTable items={tasks} />\n", "").replace("Plan", "P");
    const gone = await turn("<RecordTable", LISTS, [LISTS, without]);
    expect(await pageEditListProblem(gone, "c-tasks")).toEqual(closed("tasks"));
  });

  it("changes no list when the comments cannot be read", async () => {
    const { ctx } = await commentTurn([], { blocks: ["?"], lists: RECORDS });
    expect(await pageEditListProblem(ctx, "c-other")).toContain("could not be read");
  });

  it("is asked by every tool that writes records", async () => {
    const ctx = await turn("<Text>Mine");
    const run = (name: string, args: Record<string, unknown>) =>
      collectionTools[name]!(ctx, { args, finish: (result: unknown) => result } as never);
    const refused = { error: closed("tasks"), unchanged: true };
    const records = [{ values: { title: "New" } }];
    expect(await run("save_collection", { collection_id: "c-tasks", records })).toEqual(refused);
    expect(await run("save_collection", { collection_id: "c-tasks", name: "T" })).toEqual(refused);
    const create = { action: "create", title: "Call", starts_at: "2027-01-05T10:00:00Z" };
    expect(await run("workspace_calendar", create)).toEqual(refused);
    expect(await run("workspace_calendar", { action: "delete", record_id: "r-1" })).toEqual(
      refused,
    );
    expect(await run("workspace_calendar", { action: "update", record_id: "r-1" })).toEqual(
      refused,
    );
  });
});

it("asks for approval of a shared page's save only when the comments allow it", async () => {
  const { ctx } = await commentTurn(["<Text>Ship"], { visibility: "link" });
  const request = (args: Record<string, unknown>) =>
    ({ args: { pageId: "page-1", ...args }, heldForApproval: false }) as unknown as Parameters<
      typeof holdSharedPageSave
    >[1];
  const inside = request(change("Friday", "Thursday"));
  await holdSharedPageSave(ctx, inside);
  expect(inside.heldForApproval).toBe(true);
  const outside = request(change("Monday", "Tuesday"));
  await holdSharedPageSave(ctx, outside);
  expect(outside.heldForApproval).toBe(false);
});
