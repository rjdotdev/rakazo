import { createHash, randomBytes } from "node:crypto";
import { stableStringify } from "@rakazo/adapters";
import type {
  Actor,
  PageAction,
  PageActionPreview,
  PageActionRequest,
  PageActionRunInput,
  PageSourceError,
} from "@rakazo/contracts";
import { pageActionArgs } from "@rakazo/contracts";
import { ClientError, humanizeToolName } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  allowPageActions,
  finishPageAction,
  IsolationError,
  offerPageAction,
  readActionsConsent,
  takePageActionOffer,
} from "@rakazo/db";
import { pageActions } from "@rakazo/page-kit/compile";
import { windowCounter } from "../http/window-counter.js";
import { readPageReview, writePageReview } from "./page-collaboration.js";
import { pageToolDeps } from "./page-source.js";
import type { PageToolDeps, ResolvedPageTool } from "./page-tool-call.js";
import { PageToolRefused, resolvePageTool } from "./page-tool-call.js";

const RUN_TIMEOUT_MS = 30_000;
const RUNS_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

const REFUSALS: Record<PageSourceError | "unfinished", string> = {
  not_connected: "Connect the app this action uses, then try again.",
  forbidden: "Your approval rules block this action.",
  too_large: "The action's result was too large.",
  rate_limited: "Too many actions in a minute. Try again soon.",
  failed: "The action could not be done.",
  unfinished: "This action may not have finished. Check the connected app before trying again.",
};

/** What the reader allows: the whole declaration, so adding or changing an action asks again. */
function pageActionsDigest(actions: Record<string, PageAction>): string {
  return createHash("sha256").update(stableStringify(actions)).digest("hex");
}

type Declared = {
  actions: Record<string, PageAction>;
  digest: string;
  allowed: boolean;
  page: { id: string; spaceId: string };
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
  return { actions, digest, allowed: consent === digest, page };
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

/** Names this exact offer: its bytes, who, what version and declaration, and what it will run on. */
function offerOf(
  nonce: string,
  viewer: Actor,
  input: PageActionRequest,
  declared: Declared,
  args: Record<string, unknown>,
  tool: ResolvedPageTool,
) {
  return createHash("sha256")
    .update(
      stableStringify([
        nonce,
        viewer.userId,
        input.pageId,
        input.version,
        input.actionId,
        args,
        declared.digest,
        tool.identity,
      ]),
    )
    .digest("hex");
}

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

const runners = new WeakMap<object, ReturnType<typeof createPageActionRunner>>();

/** The one runner of a server's page actions, so its limits are shared. */
export function pageActionRunner(deps: {
  prisma: PrismaClient;
  connectors: PageToolDeps["connector"];
}) {
  let runner = runners.get(deps.prisma);
  if (!runner) {
    runner = createPageActionRunner({ ...pageToolDeps(deps), prisma: deps.prisma });
    runners.set(deps.prisma, runner);
  }
  return runner;
}

function createPageActionRunner(deps: PageToolDeps & { prisma: PrismaClient }) {
  const runs = windowCounter(MINUTE_MS);

  function refused(error: unknown): never {
    if (error instanceof PageToolRefused) {
      throw new ClientError(
        error.code === "forbidden" ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
        REFUSALS[error.code],
      );
    }
    throw error;
  }

  /** The action as declared, and the viewer's own tool for it, found the same way every time. */
  async function resolve(viewer: Actor, input: PageActionRequest, executionId?: string) {
    const { action, args } = await readPageReview(
      deps.prisma,
      viewer,
      input.pageId,
      async (tx, { page }) => chosen(await declaredActions(tx, viewer, input, page), input),
      true,
    );
    try {
      const tool = await resolvePageTool(
        deps,
        viewer,
        { pageId: input.pageId, what: `action ${input.actionId}`, tool: action.tool },
        args,
        { write: true, timeoutMs: RUN_TIMEOUT_MS, executionId },
      );
      return { action, args, tool };
    } catch (error) {
      return refused(error);
    }
  }

  return {
    /** What the person is about to confirm, and the declaration they must allow first, if any. */
    async preview(viewer: Actor, input: PageActionRequest): Promise<PageActionPreview> {
      const { action, args, tool } = await resolve(viewer, input);
      const confirmation = randomBytes(32).toString("hex");
      return writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        async (tx, { page }) => {
          const declared = await declaredActions(tx, viewer, input, page);
          await offerPageAction(
            tx,
            page,
            viewer.userId,
            offerOf(confirmation, viewer, input, declared, args, tool),
          );
          return {
            label: action.label,
            does: tool.accounts.length ? `${tool.label} (${tool.accounts.join(", ")})` : tool.label,
            details: Object.entries(args).map(([name, value]) => ({
              name: humanizeToolName(name),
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
        throw new ClientError("TOO_MANY_REQUESTS", REFUSALS.rate_limited);
      }
      const { args, tool } = await resolve(
        viewer,
        input,
        `page-action:${input.pageId}:${input.confirmation}`,
      );
      // Spent under the page lock, so a version published meanwhile or a repeated request finds
      // nothing to run; the connector is called after the lock is released.
      const { outcome, offer } = await writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        async (tx, { page }) => {
          const declared = await declaredActions(tx, viewer, input, page);
          // The page's actions are allowed per declaration; a changed one needs the reader again.
          if (!declared.allowed) {
            throw new ClientError("FORBIDDEN", "Allow this page's actions before running one.");
          }
          const offer = offerOf(input.confirmation, viewer, input, declared, args, tool);
          return {
            offer,
            outcome: await takePageActionOffer(tx, input.pageId, viewer.userId, offer),
          };
        },
        true,
      );
      if (outcome === "done") return { ok: true as const };
      if (outcome === "started") throw new ClientError("CONFLICT", REFUSALS.unfinished);
      if (outcome === "none") {
        throw new ClientError("CONFLICT", "This action was not confirmed. Review it again.");
      }
      try {
        await tool.execute();
      } catch {
        // The provider may have acted before the failure, so the spent offer is not run again.
        throw new ClientError("SERVICE_UNAVAILABLE", REFUSALS.unfinished);
      }
      await writePageReview(
        deps.prisma,
        viewer,
        input.pageId,
        (tx) => finishPageAction(tx, input.pageId, viewer.userId, offer),
        true,
      );
      return { ok: true as const };
    },
  };
}
