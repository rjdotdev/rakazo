import { createHash, randomBytes } from "node:crypto";
import type { PageActionDeps } from "@rakazo/adapters";
import { executePageAction, pageActionJob, stableStringify } from "@rakazo/adapters";
import type {
  Actor,
  PageAction,
  PageActionPreview,
  PageActionRequest,
  PageActionRunInput,
  PageDetail,
} from "@rakazo/contracts";
import { pageActionArgs } from "@rakazo/contracts";
import { ClientError, humanizeToolName } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  allowPageActions,
  IsolationError,
  offerPageAction,
  readActionsConsent,
  runAsSystem,
  takePageActionOffer,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { pageActions } from "@rakazo/page-kit/compile";
import { windowCounter } from "../http/window-counter.js";
import { writePageReview } from "./page-collaboration.js";

const RUNS_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

function outcomeError(status: string | undefined) {
  switch (status) {
    case "succeeded":
      return new ClientError("CONFLICT", "This action already ran.");
    case "forbidden":
      return new ClientError("FORBIDDEN", "This action is no longer allowed.");
    case "not_connected":
      return new ClientError(
        "SERVICE_UNAVAILABLE",
        "Connect the app this action uses, then try again.",
      );
    case "failed":
      return new ClientError("SERVICE_UNAVAILABLE", "The action could not be started.");
    case "pending":
      return new ClientError("CONFLICT", "This action is still pending. Don’t send it again.");
    default:
      return new ClientError(
        "CONFLICT",
        "This action may already have run. A duplicate is blocked. Check the connected app.",
      );
  }
}

export async function pageActionOutcomes(
  prisma: PrismaClient,
  viewer: Actor,
  pageId: string,
  version: number,
): Promise<PageDetail["actionOutcomes"]> {
  const rows = await runAsSystem(
    "read the page owner's action outcomes",
    () =>
      prisma.$queryRaw<{ actionId: string; operationId: string; status: string }[]>`
      SELECT DISTINCT ON ("actionId") "actionId", id AS "operationId", status
      FROM page_action_runs
      WHERE "pageId" = ${pageId} AND version = ${version} AND "actionId" IS NOT NULL
        AND "userId" = ${viewer.userId} AND "spaceId" = ${viewer.spaceId}
      ORDER BY "actionId", "createdAt" DESC, id DESC`,
  );
  return rows.map(({ actionId, operationId, status }) => {
    if (status === "pending" || status === "dispatched")
      return { actionId, operationId, state: "running" };
    if (status === "succeeded") return { actionId, operationId, state: "done" };
    return { actionId, operationId, state: "failed", message: outcomeError(status).message };
  });
}

/** What the reader allows: the whole declaration, so adding or changing an action asks again. */
function pageActionsDigest(actions: Record<string, PageAction>): string {
  return createHash("sha256").update(stableStringify(actions)).digest("hex");
}

type Declared = {
  actions: Record<string, PageAction>;
  digest: string;
  allowed: boolean;
};

/**
 * The actions of the page's current version, from the stored source, and whether the owner has
 * allowed exactly that declaration. An older version's declaration is never offered or run. The
 * request names the page, version and action; the tool and fixed arguments are never taken from it.
 */
async function declaredActions(
  tx: Prisma.TransactionClient,
  viewer: Actor,
  input: { pageId: string; version: number },
  page: { id: string; spaceId: string; currentVersion: number },
): Promise<Declared> {
  if (page.currentVersion !== input.version) {
    throw new ClientError("CONFLICT", "The page changed. Reopen it before using its actions.");
  }
  const stored = await tx.pageVersion.findUnique({
    where: { pageId_version: { pageId: input.pageId, version: input.version } },
    select: { source: true },
  });
  if (!stored) throw new IsolationError();
  let actions: Record<string, PageAction> = {};
  try {
    actions = pageActions(stored.source);
  } catch {
    // A page that declares none it can use has nothing to allow or run.
  }
  const digest = pageActionsDigest(actions);
  const consent = await readActionsConsent(tx, input.pageId, viewer.userId);
  return { actions, digest, allowed: consent === digest };
}

function chosen(declared: Declared, input: PageActionRequest) {
  const action = Object.hasOwn(declared.actions, input.actionId)
    ? declared.actions[input.actionId]
    : undefined;
  if (!action) throw new ClientError("NOT_FOUND", "This page does not offer that action.");
  const built = pageActionArgs(action, input.values);
  if ("error" in built) throw new ClientError("BAD_REQUEST", built.error);
  return { action, args: built.args };
}

/** Names this exact run: who, which page version, which action, and what it will run with. */
function offerOf(
  confirmation: string,
  viewer: Actor,
  input: PageActionRequest,
  declared: Declared,
  args: Record<string, unknown>,
) {
  return createHash("sha256")
    .update(
      stableStringify([
        confirmation,
        viewer.userId,
        input.pageId,
        input.version,
        input.actionId,
        args,
        declared.digest,
      ]),
    )
    .digest("hex");
}

async function checkPrevious(
  tx: Prisma.TransactionClient,
  pageId: string,
  action: PageAction,
  args: Record<string, unknown>,
) {
  const digest = createHash("sha256")
    .update(stableStringify([action.tool, args]))
    .digest("hex");
  const previous = await tx.pageActionRun.findFirst({
    where: { pageId, digest, status: { in: ["pending", "dispatched", "uncertain"] } },
    select: { status: true },
  });
  if (previous) throw outcomeError(previous.status);
  return digest;
}

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

const runners = new WeakMap<object, ReturnType<typeof createPageActionRunner>>();

/** The one runner of a server's page actions, so its limits are shared. */
export function pageActionRunner(deps: PageActionDeps) {
  let runner = runners.get(deps.prisma);
  if (!runner) {
    runner = createPageActionRunner(deps);
    runners.set(deps.prisma, runner);
  }
  return runner;
}

function createPageActionRunner(deps: PageActionDeps) {
  const runs = windowCounter(MINUTE_MS);

  return {
    /** What the person is about to confirm, and the declaration they must allow first, if any. */
    preview(viewer: Actor, input: PageActionRequest): Promise<PageActionPreview> {
      return writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        async (tx, { page }) => {
          const declared = await declaredActions(tx, viewer, input, page);
          const { action, args } = chosen(declared, input);
          await checkPrevious(tx, input.pageId, action, args);
          const confirmation = randomBytes(32).toString("hex");
          await offerPageAction(
            tx,
            page,
            viewer.userId,
            offerOf(confirmation, viewer, input, declared, args),
          );
          return {
            label: action.label,
            does: humanizeToolName(action.tool),
            details: Object.entries(args).map(([name, value]) => ({
              name,
              value: shown(value),
            })),
            confirmation,
            consent: declared.allowed
              ? null
              : Object.values(declared.actions).map(({ label, tool }) => ({
                  label,
                  does: humanizeToolName(tool),
                })),
          };
        },
        true,
      );
    },

    async allow(viewer: Actor, input: { pageId: string; version: number }) {
      // Allowing is the reader's own state, written under the page lock like their saved values,
      // and for the declaration the lock sees as current.
      await writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        async (tx, { page }) => {
          const declared = await declaredActions(tx, viewer, input, page);
          if (!Object.keys(declared.actions).length) {
            throw new ClientError("NOT_FOUND", "This page offers no actions.");
          }
          await allowPageActions(tx, page, viewer.userId, declared.digest);
        },
        true,
      );
      return { ok: true as const };
    },

    async run(viewer: Actor, input: PageActionRunInput) {
      if (runs(`${viewer.spaceId}:${viewer.userId}:${input.pageId}`) > RUNS_PER_MINUTE) {
        throw new ClientError("TOO_MANY_REQUESTS", "Too many actions in a minute. Try again soon.");
      }
      // Checked and spent under the page lock, so a version published meanwhile or a repeated
      // request finds nothing to run; the connector is called after the lock is released.
      const id = await writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        async (tx, { page }) => {
          const declared = await declaredActions(tx, viewer, input, page);
          const picked = chosen(declared, input);
          // The page's actions are allowed per declaration; a changed one needs the reader again.
          if (!declared.allowed) {
            throw new ClientError("FORBIDDEN", "Allow this page's actions before running one.");
          }
          const id = offerOf(input.confirmation, viewer, input, declared, picked.args);
          if (!(await takePageActionOffer(tx, input.pageId, viewer.userId, id))) {
            const previous = await tx.pageActionRun.findUnique({
              where: { id },
              select: { status: true },
            });
            if (previous) throw outcomeError(previous.status);
            throw new ClientError("CONFLICT", "This action was not confirmed. Review it again.");
          }
          const digest = await checkPrevious(tx, input.pageId, picked.action, picked.args);
          await tx.pageActionRun.create({
            data: {
              id,
              actionId: input.actionId,
              pageId: input.pageId,
              version: input.version,
              userId: viewer.userId,
              spaceId: viewer.spaceId,
              consent: declared.digest,
              digest,
              status: "pending",
              request: { tool: picked.action.tool, args: picked.args as Prisma.InputJsonObject },
            },
          });
          await deps.jobs.enqueueIn(tx, pageActionJob(id, true));
          return id;
        },
        true,
      );
      const status = await bestEffort("start confirmed page action", executePageAction(deps, id));
      if (status !== "succeeded" && status !== "pending" && status !== undefined)
        throw outcomeError(status);
      return { ok: true as const, operationId: id, pending: status !== "succeeded" };
    },
  };
}
