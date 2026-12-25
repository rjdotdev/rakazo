import type { PageEditBlock, PageVisibility } from "@rakazo/contracts";
import { pageSourceMarks } from "@rakazo/page-kit/page-edit";
import { expect, it, vi } from "vitest";
import type { RunContext } from "../../assembly/run-context.js";
import { holdSharedPageSave, pageTools } from "../run-tools-pages.js";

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

const spotOf = (code: string) => {
  const { start, end, hash } = pageSourceMarks(SOURCE).find((mark) =>
    SOURCE.startsWith(code, mark.start),
  )!;
  return { start, end, hash, text: code };
};

/** A turn started by comments on the page's version 1, whose saves are kept as new versions. */
function commentTurn(
  codes: string[],
  options: {
    blocks?: unknown[];
    run?: Record<string, unknown>;
    visibility?: PageVisibility;
    versions?: string[];
  } = {},
) {
  const versions = [...(options.versions ?? [SOURCE])];
  const block: PageEditBlock = {
    kind: "page_edit",
    pageId: "page-1",
    version: 1,
    spots: codes.map(spotOf),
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
    message: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "message-1" ? { id: where.id, blocks } : null,
      ),
      findMany: vi.fn(async () => []),
      create: vi.fn(),
    },
    run: {
      findFirst: vi.fn(async () => ({
        id: "run-1",
        trigger: "user",
        status: "completed",
        sourceMessageId: "message-1",
        sourceMessage: { id: "message-1", blocks },
        thread: null,
      })),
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
  const { save, versions } = commentTurn(["<Text>Ship"]);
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

it("refuses a change outside it, whether by edits or by the whole source", async () => {
  const { save, versions } = commentTurn(["<Text>Ship"]);
  const outside = refusal("outside the parts");
  expect(await save(change("Monday", "Tuesday"))).toMatchObject(outside);
  expect(await save({ source: SOURCE.replace("Monday", "Tuesday") })).toMatchObject(outside);
  expect(await save({ source: SOURCE.replace("Friday", "Thursday") })).toMatchObject({
    version: 2,
  });
  expect(versions).toHaveLength(2);
});

it("keeps the page's title, icon and pin, and every other page, out of reach", async () => {
  const { save, versions } = commentTurn(["<Text>Ship"]);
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
  const { save } = commentTurn(["<ProductCard"]);
  expect(await save({ images: { harbour: "file-1" } })).toMatchObject(
    refusal("Image harbour is also shown outside"),
  );
  // The comments allow this one, so it goes on to read the file, where this turn is stopped.
  await expect(save({ images: { quay: "file-1" } })).rejects.toThrow("aborted");
});

it("limits a helper the comment turn started in the same way", async () => {
  const { save } = commentTurn(["<Text>Ship"], {
    run: { trigger: "helper", sourceMessageId: "card-1", delegatedFromRunId: "run-1", id: "run-2" },
  });
  expect(await save(change("Monday", "Tuesday"))).toMatchObject(refusal("outside the parts"));
});

it("saves nothing when what was commented on cannot be read", async () => {
  const unreadable = refusal("could not be read");
  const broken = commentTurn([], { blocks: [{ kind: "page_edit", spots: "?" }] });
  expect(await broken.save(change("Friday", "Thursday"))).toMatchObject(unreadable);
  const lost = commentTurn([], { blocks: ["?", { kind: "text", text: "Hi" }] });
  expect(await lost.save(change("Friday", "Thursday"))).toMatchObject(unreadable);
});

it("follows a part that moved before the save, and closes one that changed meanwhile", async () => {
  const moved = SOURCE.replace('title="Plan"', 'title="The plan for spring"');
  const { save } = commentTurn(["<Text>Ship"], { versions: [SOURCE, moved] });
  expect(await save(change("Friday", "Thursday"))).toMatchObject({ version: 3 });
  const gone = commentTurn(["<Text>Ship"], {
    versions: [SOURCE, moved.replace("Ship on Friday.", "Shipped.")],
  });
  expect(await gone.save(change("Shipped.", "Done."))).toMatchObject(
    refusal("no longer on the page"),
  );
});

it("shows the code of each commented part when the page is read, as outside content", async () => {
  const { ctx, save } = commentTurn(["<Text>Review", "<Text>Ship"]);
  expect(await save({})).toMatchObject({
    source: SOURCE,
    commentedSpots: [
      { comment: 1, text: "<Text>Review", code: "<Text>Review on Monday.</Text>" },
      { comment: 2, text: "<Text>Ship", code: "<Text>Ship on Friday.</Text>" },
    ],
  });
  expect(ctx.state.outsideText.toLowerCase()).toContain("ship on friday");
});

it("asks for approval of a shared page's save only when the comments allow it", async () => {
  const { ctx } = commentTurn(["<Text>Ship"], { visibility: "link" });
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
