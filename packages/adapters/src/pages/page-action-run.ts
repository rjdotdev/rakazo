import type { BackgroundJob, BackgroundJobAttempt, JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  assertSpaceNotPaused,
  Prisma,
  pageOwnerWhere,
  readJsonColumn,
  runAsSystem,
  runAsTenant,
  signalPageUsers,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import * as z from "zod";
import type { PageToolDeps } from "./page-tool-call.js";
import { PageToolRefused, pageToolDeps, runPageTool } from "./page-tool-call.js";

const TIMEOUT_MS = 30_000;
const key = (id: string) => `page-action:${id}`;
const requestSchema = z.object({ tool: z.string(), args: z.record(z.string(), z.json()) });

export function pageActionJob(id: string, backup = false): BackgroundJob {
  return {
    name: "page.action",
    payload: { id },
    replaceKey: key(id),
    availableAt: backup ? new Date(Date.now() + TIMEOUT_MS + 15_000) : undefined,
    maxAttempts: 5,
  };
}

export type PageActionDeps = {
  prisma: PrismaClient;
  events: ThreadEvents;
  jobs: JobPublisher;
  connectors: PageToolDeps["connector"];
};

export function executePageAction(
  deps: PageActionDeps,
  id: string,
  attempt?: BackgroundJobAttempt,
) {
  const { prisma, jobs } = deps;
  return runAsSystem("recover a confirmed page action", async () => {
    const run = await prisma.pageActionRun.findUnique({ where: { id } });
    if (!run) return "forbidden";
    const finish = async (from: string[], status: string) => {
      const { count } = await prisma.pageActionRun.updateMany({
        where: { id, status: { in: from } },
        data: { status, request: Prisma.DbNull },
      });
      if (!count) return "uncertain";
      await bestEffort("signal page action outcome", signalPageUsers(deps.events, [run.userId]));
      await bestEffort("cancel page action backup", jobs.cancel(key(id)));
      return status;
    };
    if (run.status === "dispatched") return finish(["dispatched"], "uncertain");
    if (run.status !== "pending") return run.status;
    const request = readJsonColumn(
      requestSchema,
      run.request,
      { table: "page_action_runs", column: "request", id },
      "reject",
    );
    const { pageId, spaceId, userId, version, consent } = run;
    const viewer = { spaceId, userId };
    let dispatched = false;
    try {
      await runAsTenant(viewer, () =>
        runPageTool(
          pageToolDeps(deps),
          viewer,
          { pageId, what: "action", tool: request.tool },
          request.args,
          {
            write: true,
            timeoutMs: TIMEOUT_MS,
            operationId: key(id),
            beforeExecute: () =>
              runAsSystem(
                "claim a still-authorized page action before connector dispatch",
                async () => {
                  await assertSpaceNotPaused(prisma, spaceId);
                  const { count } = await prisma.pageActionRun.updateMany({
                    where: {
                      id,
                      status: "pending",
                      page: {
                        ...pageOwnerWhere(viewer),
                        currentVersion: version,
                        readerStates: { some: { userId, actionsConsent: consent } },
                      },
                    },
                    data: { status: "dispatched", request: Prisma.DbNull },
                  });
                  if (!count) throw new PageToolRefused("forbidden");
                  dispatched = true;
                },
              ),
          },
        ),
      );
    } catch (error) {
      if (dispatched) return finish(["dispatched"], "uncertain");
      if (error instanceof PageToolRefused && error.code !== "failed") {
        return finish(["pending"], error.code);
      }
      if (!attempt) {
        await jobs.enqueue(pageActionJob(id));
        return "pending";
      }
      if (attempt.number < attempt.max) throw error;
      return finish(["pending"], "failed");
    }
    return finish(["dispatched", "uncertain"], "succeeded");
  });
}
