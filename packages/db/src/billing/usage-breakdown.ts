import type { Actor, UsageBreakdown, UsageBreakdownInput } from "@rakazo/contracts";
import { MediaModelRoleSchema } from "@rakazo/contracts";
import { validTimezoneOrUtc, wallClock, zonedDateTime } from "@rakazo/core";
import { Prisma } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import type { PrismaClient } from "../generated/prisma/client.js";

/**
 * Images and videos made on a member's own key. They count no tokens, and one without a known cost
 * leaves the cost total to the others, so neither makes a total unknown.
 */
export const MEDIA_OPERATION_KINDS = [...MediaModelRoleSchema.options];
const DAY_MS = 86_400_000;
const isMedia = Prisma.sql`u."operationKind" IN (${Prisma.join(MEDIA_OPERATION_KINDS)})`;

type Measures = {
  modelCalls: number | null;
  inputTokens: number | null;
  inputComplete: boolean | null;
  outputTokens: number | null;
  outputComplete: boolean | null;
  totalTokens: number | null;
  totalComplete: boolean | null;
  costUsd: number | null;
  costComplete: boolean | null;
};
type Totals = Measures & { runs: number };
type BreakdownRow = {
  totals: Totals;
  models: (Totals & {
    provider: string;
    model: string;
    cachedTokens: number | null;
    cachedComplete: boolean | null;
  })[];
  days: (Measures & { day: number })[];
  bots: (Totals & { botId: string; name: string | null; deleted: boolean })[];
  modelOptions: { provider: string; model: string }[];
  routines: (Totals & { routineId: string | null; name: string | null; botName: string | null })[];
};

const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

// A measured sum with nothing in it is a group of media only, which has no such figure; a point
// on the chart counts that as nothing, so a month adding it up stays known.
const complete = (value: number | null, measured: boolean | null, nothing: 0 | null = null) =>
  measured ? (value ?? nothing) : null;
const totalsOf = (row: Measures, nothing: 0 | null = null) => ({
  modelCalls: row.modelCalls ?? 0,
  inputTokens: complete(row.inputTokens, row.inputComplete, nothing),
  outputTokens: complete(row.outputTokens, row.outputComplete, nothing),
  totalTokens: complete(row.totalTokens, row.totalComplete, nothing),
  costUsd: complete(row.costUsd, row.costComplete, nothing),
});

/**
 * The member's own usage in every Space they belong to, or in the one `input.spaceId` names.
 * Days are cut in JavaScript and handed to the query as instants, so the database never needs
 * to know the member's timezone, whose name it may not recognise.
 */
export function readUsageBreakdown(
  prisma: PrismaClient,
  actor: Pick<Actor, "userId">,
  input: UsageBreakdownInput,
): Promise<UsageBreakdown> {
  // Every statement below is limited to the member's own rows in Spaces they belong to.
  return runAsSystem("a member's usage across their Spaces", async () => {
    const spaceIds = await spaceIdsOf(prisma, actor, input);
    return (await breakdown(prisma, actor.userId, spaceIds, input)).report;
  });
}

const spaceIdsOf = async (
  prisma: PrismaClient,
  actor: Pick<Actor, "userId">,
  input: UsageBreakdownInput,
) =>
  (
    await prisma.spaceMember.findMany({
      where: { userId: actor.userId, ...(input.spaceId ? { spaceId: input.spaceId } : {}) },
      select: { spaceId: true },
    })
  ).map((membership) => membership.spaceId);

export type RoutineHealth = {
  id: string;
  name: string;
  botName: string | null;
  runs: number;
  failedRuns: number;
  /** Seconds the longest finished run took, or null when none has finished. */
  slowestRunSeconds: number | null;
};

/**
 * What a bot is shown of its member's usage: the same breakdown the usage page reads, over the last
 * `days` days, plus how the member's routines ran in that window. Limited to the member's own rows
 * in the one Space.
 */
export function readUsageReport(
  prisma: PrismaClient,
  input: { userId: string; spaceId: string; botId?: string; days: number },
): Promise<{ usage: UsageBreakdown; routines: RoutineHealth[] }> {
  return runAsSystem("a member's usage and routine runs in one Space", async () => {
    const query = {
      spaceId: input.spaceId,
      botId: input.botId,
      range: "30d" as const,
      days: input.days,
    };
    const spaceIds = await spaceIdsOf(prisma, { userId: input.userId }, query);
    const { report, since } = await breakdown(prisma, input.userId, spaceIds, query);
    const routines = await prisma.$queryRaw<RoutineHealth[]>(Prisma.sql`
      SELECT ro.id, ro.name, b.name AS "botName", COUNT(*)::int AS runs,
        (COUNT(*) FILTER (WHERE r.status = 'failed'))::int AS "failedRuns",
        MAX(EXTRACT(EPOCH FROM (r."completedAt" - r."startedAt")))::double precision AS "slowestRunSeconds"
      FROM runs r
      JOIN routines ro ON ro.id = r."routineId" AND ro."spaceId" = ANY(${spaceIds}::text[])
      LEFT JOIN bots b ON b.id = ro."botId" AND b."spaceId" = ANY(${spaceIds}::text[])
      WHERE r."spaceId" = ANY(${spaceIds}::text[]) AND r."userId" = ${input.userId}
        AND r."createdAt" >= ${since}::timestamp(3)
        ${input.botId ? Prisma.sql`AND r."botId" = ${input.botId}` : Prisma.empty}
      GROUP BY ro.id, ro.name, b.name
      ORDER BY "failedRuns" DESC, runs DESC, ro.id
    `);
    return { usage: report, routines };
  });
}

async function breakdown(
  prisma: PrismaClient,
  userId: string,
  spaceIds: string[],
  input: UsageBreakdownInput,
): Promise<{ report: UsageBreakdown; since: string }> {
  const inSpaces = Prisma.sql`ANY(${spaceIds}::text[])`;
  const now = new Date();
  const member = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  const timezone = validTimezoneOrUtc(member?.timezone ?? "UTC");
  const localDay = (at: Date) => wallClock(at, timezone).slice(0, 10);
  const lastDay = localDay(now);

  const owned = Prisma.sql`u."spaceId" = ${inSpaces} AND u."userId" = ${userId} AND u."fundingSource" = 'customer'`;
  const selection = Prisma.sql`
    ${input.provider ? Prisma.sql`AND u.provider = ${input.provider}` : Prisma.empty}
    ${input.model ? Prisma.sql`AND u.model = ${input.model}` : Prisma.empty}
    ${input.botId ? Prisma.sql`AND u."botId" = ${input.botId}` : Prisma.empty}
  `;

  // An explicit `days` replaces `range`, so only a range of "all" with no `days` is unbounded.
  const unbounded = input.range === "all" && input.days === undefined;
  let firstDay = lastDay;
  if (unbounded) {
    const [first] = await prisma.$queryRaw<{ at: Date | null }[]>(Prisma.sql`
      SELECT MIN(u."createdAt") AS at FROM usage_records u
      WHERE ${owned} AND u."createdAt" <= ${now}::timestamp(3) ${selection}
    `);
    if (first?.at) firstDay = localDay(first.at);
  } else {
    const days = input.days ?? (input.range === "today" ? 1 : input.range === "7d" ? 7 : 30);
    firstDay = new Date(Date.parse(`${lastDay}T00:00:00Z`) - (days - 1) * DAY_MS)
      .toISOString()
      .slice(0, 10);
  }
  const days: string[] = [];
  for (let day = firstDay; day <= lastDay; day = nextDay(day)) days.push(day);
  const dayStarts = days.map((day) => zonedDateTime(day, timezone)!.toISOString());
  const since = unbounded
    ? Prisma.empty
    : Prisma.sql`AND u."createdAt" >= ${dayStarts[0]}::timestamp(3)`;

  const runs = Prisma.sql`COUNT(DISTINCT u."runId")::int AS runs`;
  const measures = Prisma.sql`
    SUM(u."modelCalls")::double precision AS "modelCalls",
    SUM(u."inputTokens") AS "inputTokens",
    BOOL_AND(u."inputComplete") AS "inputComplete",
    SUM(u."outputTokens") AS "outputTokens",
    BOOL_AND(u."outputComplete") AS "outputComplete",
    SUM(u."totalTokens") AS "totalTokens",
    BOOL_AND(u."totalComplete") AS "totalComplete",
    SUM(u."costUsd") AS "costUsd",
    BOOL_AND(u."costComplete") AS "costComplete"
  `;
  const largestFirst = Prisma.sql`COALESCE(t."totalTokens", 0) DESC, t."modelCalls" DESC`;

  // One statement reads one snapshot, and its single pass over the member's calls folds them
  // into one row per run, day, model and bot before every section sums those.
  const [row] = await prisma.$queryRaw<BreakdownRow[]>(Prisma.sql`
    WITH RECURSIVE calls AS (
      SELECT COALESCE(u."parentRunId", u."runId") AS "runId",
        width_bucket(u."createdAt", ${dayStarts}::timestamp(3)[]) AS day,
        u.provider, u.model, u."botId",
        COUNT(*) AS "modelCalls",
        SUM(u."inputTokens")::double precision AS "inputTokens",
        BOOL_AND(u."inputTokens" IS NOT NULL OR ${isMedia}) AS "inputComplete",
        SUM(u."outputTokens")::double precision AS "outputTokens",
        BOOL_AND(u."outputTokens" IS NOT NULL OR ${isMedia}) AS "outputComplete",
        SUM(u."totalTokens")::double precision AS "totalTokens",
        BOOL_AND(u."totalTokens" IS NOT NULL OR ${isMedia}) AS "totalComplete",
        SUM(u."costUsd")::double precision AS "costUsd",
        BOOL_AND(u."costUsd" IS NOT NULL OR ${isMedia}) AS "costComplete",
        SUM(u."cacheReadTokens")::double precision AS "cachedTokens",
        -- Rows from before cache reads were measured hold a zero and no total, so a zero counts
        -- as measured only where the row's total is; any other count was measured.
        BOOL_AND(COALESCE(u."cacheReadTokens" > 0 OR (u."cacheReadTokens" = 0 AND u."totalTokens" IS NOT NULL), false) OR ${isMedia}) AS "cachedComplete"
      FROM usage_records u
      WHERE ${owned} AND u."createdAt" <= ${now}::timestamp(3) ${since}
      GROUP BY 1, 2, 3, 4, 5
    ), selected AS (
      SELECT * FROM calls u WHERE true ${selection}
    ), by_run AS (
      SELECT u."runId", ${measures} FROM selected u GROUP BY 1
    ), chain AS (
      SELECT u."runId", r."routineId", r."delegatedFromRunId", 0 AS depth
      FROM by_run u
      JOIN runs r ON r.id = u."runId" AND r."spaceId" = ${inSpaces} AND r."userId" = ${userId}
      UNION ALL
      SELECT chain."runId", r."routineId", r."delegatedFromRunId", chain.depth + 1
      FROM chain
      JOIN runs r ON r.id = chain."delegatedFromRunId" AND r."spaceId" = ${inSpaces} AND r."userId" = ${userId}
      WHERE chain."routineId" IS NULL AND chain.depth < 16
    )
    SELECT
      (SELECT row_to_json(t) FROM (SELECT ${runs}, ${measures} FROM selected u) t) AS totals,
      (SELECT COALESCE(json_agg(t ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u.provider, u.model, ${runs}, ${measures},
          SUM(u."cachedTokens") AS "cachedTokens", BOOL_AND(u."cachedComplete") AS "cachedComplete"
        FROM selected u GROUP BY u.provider, u.model
      ) t) AS models,
      (SELECT COALESCE(json_agg(t), '[]') FROM (
        SELECT u.day, ${measures} FROM selected u GROUP BY u.day
      ) t) AS days,
      -- The selectors list everything used in the range, so any bot/model pair stays selectable.
      (SELECT COALESCE(json_agg(t ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u."botId", COALESCE(b.name, bd.name) AS name, (b.id IS NULL) AS deleted, ${runs}, ${measures}
        FROM calls u
        LEFT JOIN bots b ON b.id = u."botId"
        LEFT JOIN bot_deletions bd ON bd.id = u."botId"
        WHERE u."botId" IS NOT NULL
        GROUP BY u."botId", b.id, b.name, bd.name
      ) t) AS bots,
      (SELECT COALESCE(json_agg(json_build_object('provider', t.provider, 'model', t.model) ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u.provider, u.model, SUM(u."totalTokens") AS "totalTokens", SUM(u."modelCalls") AS "modelCalls"
        FROM calls u GROUP BY u.provider, u.model
      ) t) AS "modelOptions",
      (SELECT COALESCE(json_agg(t ORDER BY t."routineId" IS NULL, ${largestFirst}, t."routineId"), '[]') FROM (
        SELECT ro.id AS "routineId", ro.name, b.name AS "botName", COUNT(u."runId")::int AS runs, ${measures}
        FROM by_run u
        LEFT JOIN chain c ON c."runId" = u."runId" AND c."routineId" IS NOT NULL
        LEFT JOIN routines ro ON ro.id = c."routineId" AND ro."spaceId" = ${inSpaces}
        LEFT JOIN bots b ON b.id = ro."botId" AND b."spaceId" = ${inSpaces}
        GROUP BY ro.id, ro.name, b.name
      ) t) AS routines
  `);
  if (!row) throw new Error("usage breakdown returned no row");

  const totals = (() => {
    const raw = row.totals;
    if (!raw.modelCalls) {
      return {
        runs: 0,
        modelCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
    }
    // A few calls without a count (an interrupted one) must not blank the whole total.
    const tokensPartial = !raw.totalComplete && raw.totalTokens !== null;
    return {
      runs: raw.runs,
      ...totalsOf({ ...raw, totalComplete: raw.totalComplete || tokensPartial }),
      tokensPartial,
    };
  })();

  type Point = ReturnType<typeof totalsOf>;
  const points = new Map(row.days.map((point) => [days[point.day - 1], totalsOf(point, 0)]));
  const overTimeUnit =
    unbounded && Date.parse(lastDay) - Date.parse(firstDay) > 60 * DAY_MS ? "month" : "day";
  const empty: Point = {
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  const add = (a: number | null, b: number | null) => (a == null || b == null ? null : a + b);
  const overTime: ({ date: string } & Point)[] = [];
  // Every day or month in the range gets a point, so quiet stretches show as gaps.
  for (const day of row.days.length > 0 ? days : []) {
    const date = overTimeUnit === "month" ? `${day.slice(0, 7)}-01` : day;
    const point = points.get(day) ?? empty;
    const last = overTime.at(-1);
    if (last?.date !== date) {
      overTime.push({ date, ...point });
      continue;
    }
    last.modelCalls += point.modelCalls;
    last.inputTokens = add(last.inputTokens, point.inputTokens);
    last.outputTokens = add(last.outputTokens, point.outputTokens);
    last.totalTokens = add(last.totalTokens, point.totalTokens);
    last.costUsd = add(last.costUsd, point.costUsd);
  }

  const report: UsageBreakdown = {
    range: input.range,
    totals,
    modelOptions: row.modelOptions,
    models: row.models.map((model) => ({
      provider: model.provider,
      model: model.model,
      ...totalsOf(model),
      cachedTokens: complete(model.cachedTokens, model.cachedComplete),
    })),
    routines: row.routines.map((routine) => ({
      id: routine.routineId,
      name: routine.name,
      botName: routine.botName,
      runs: routine.runs,
      ...totalsOf(routine),
    })),
    overTimeUnit,
    overTime,
    bots: row.bots.map((bot) => ({
      id: bot.botId,
      name: bot.name,
      deleted: bot.deleted,
      runs: bot.runs,
      ...totalsOf(bot),
    })),
  };
  return { report, since: dayStarts[0]! };
}
