import { describe, expect, it, vi } from "vitest";
import { READ_ONLY_AGENT_TOOLS, selectBuiltinToolsForRun } from "./run-tool-selection.js";
import { usageReport } from "./run-tools-usage.js";

const measures = { modelCalls: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 };
const model = (name: string, costUsd: number | null, totalTokens: number) => ({
  provider: "p",
  model: name,
  ...measures,
  totalTokens,
  costUsd,
  cachedTokens: 0,
});

const routineRow = (name: string, runs: number, failedRuns: number, slowest: number | null) => ({
  id: name,
  name,
  botName: "Alpha",
  runs,
  failedRuns,
  slowestRunSeconds: slowest,
});
const routineRows = [routineRow("Digest", 4, 3, 61), routineRow("Sweep", 2, 0, null)];
const manyRoutineRows = Array.from({ length: 25 }, (_, index) => routineRow(`R${index}`, 1, 0, 1));

function fakeRun(
  options: { ownerStartedRun?: boolean; outside?: boolean; many?: boolean; member?: boolean } = {},
) {
  const { ownerStartedRun = true, outside = false, many = false, member = true } = options;
  const breakdownRow = {
    totals: {
      runs: 3,
      ...measures,
      inputComplete: true,
      outputComplete: true,
      totalComplete: true,
      costUsd: null,
      costComplete: false,
    },
    models: [model("unpriced", null, 9_000), model("cheap", 0.01, 10), model("dear", 2, 20)].map(
      (row) => ({
        ...row,
        inputComplete: true,
        outputComplete: true,
        totalComplete: true,
        costComplete: row.costUsd !== null,
        cachedComplete: true,
      }),
    ),
    days: [],
    bots: [],
    modelOptions: [],
    routines: [],
  };
  const prisma = {
    spaceMember: { findMany: vi.fn(async () => (member ? [{ spaceId: "space-1" }] : [])) },
    user: { findUnique: async () => ({ timezone: "UTC" }) },
    bot: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; spaceId: string } }) =>
        where.spaceId === "space-1" && where.id === "bot-1" ? { id: "bot-1" } : null,
      ),
    },
    $queryRaw: vi.fn(async (query: { sql: string; values: unknown[] }) =>
      query.sql.includes("FROM runs r") ? (many ? manyRoutineRows : routineRows) : [breakdownRow],
    ),
  };
  const ctx = {
    deps: { prisma },
    run: { spaceId: "space-1", userId: "owner" },
    source: { ownerStartedRun, messagingChannelRun: false },
    trust: { receivedOutsideMessage: async () => outside },
  };
  const call = (args: Record<string, unknown>, executionId = "call-1") =>
    usageReport(
      ctx as never,
      {
        name: "usage_report",
        args,
        executionId,
        finish: async (result: unknown) => result,
      } as never,
    );
  return { prisma, call };
}

describe("usage_report", () => {
  it("reports an unknown cost as unknown and ranks it after every known cost", async () => {
    const { call } = fakeRun();
    const report = (await call({})) as {
      days: number;
      totals: { costUsd: unknown };
      topModels: { model: string; costUsd: unknown }[];
      routines: unknown[];
    };
    expect(report.days).toBe(7);
    expect(report.totals.costUsd).toBe("unknown");
    expect(report.topModels.map((row) => [row.model, row.costUsd])).toEqual([
      ["dear", 2],
      ["cheap", 0.01],
      ["unpriced", "unknown"],
    ]);
    expect(report.routines).toEqual([
      expect.objectContaining({ name: "Digest", runs: 4, failedRuns: 3, slowestRunSeconds: 61 }),
      expect.objectContaining({ name: "Sweep", runs: 2, failedRuns: 0, slowestRunSeconds: null }),
    ]);
  });

  it("reads only the asking member's rows in the run's Space", async () => {
    const { call, prisma } = fakeRun();
    await call({ days: 30 });
    expect(prisma.spaceMember.findMany).toHaveBeenCalledWith({
      where: { userId: "owner", spaceId: "space-1" },
      select: { spaceId: true },
    });
    const values = prisma.$queryRaw.mock.calls.flatMap(([query]) => query.values);
    expect(values).toContain("owner");
    expect(values).toContain("space-1");
  });

  it("reports every routine, not only the first 20", async () => {
    const { call } = fakeRun({ many: true });
    const report = (await call({})) as { routines: unknown[] };
    expect(report.routines).toHaveLength(25);
  });

  it("limits the routine query to the member's verified Spaces", async () => {
    const { call, prisma } = fakeRun({ member: false });
    await call({});
    const routine = prisma.$queryRaw.mock.calls
      .map(([query]) => query)
      .find((query) => query.sql.includes("FROM runs r"))!;
    expect(routine.values).toContainEqual([]);
    expect(routine.values).not.toContain("space-1");
  });

  it("refuses a bot from another Space and a window over 30 days", async () => {
    const { call, prisma } = fakeRun();
    await expect(call({ bot_id: "bot-elsewhere" })).resolves.toEqual({
      error: 'No bot with id "bot-elsewhere" in this space.',
    });
    await expect(call({ days: 31 })).resolves.toHaveProperty("error");
    await expect(call({ days: 0 })).resolves.toHaveProperty("error");
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    await expect(call({ bot_id: "bot-1", days: 3 })).resolves.toHaveProperty("totals");
  });

  it("shows nothing outside the owner's own conversation", async () => {
    for (const run of [fakeRun({ ownerStartedRun: false }), fakeRun({ outside: true })]) {
      await expect(run.call({})).resolves.toEqual({
        error: "Usage is shown only in a chat the user started.",
      });
      expect(run.prisma.$queryRaw).not.toHaveBeenCalled();
    }
  });

  it("is read-only and offered only on runs the owner started", () => {
    expect(READ_ONLY_AGENT_TOOLS.has("usage_report")).toBe(true);
    const offered = (trigger: string, messagingChannelRun = false) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: false,
        groupId: null,
        trigger,
        semanticMemoryEnabled: false,
        messagingChannelRun,
      }).find((tool) => tool.name === "usage_report");
    expect(offered("user")?.readOnly).toBe(true);
    expect(offered("messaging", true)).toBeUndefined();
    expect(offered("webhook")).toBeUndefined();
  });
});
