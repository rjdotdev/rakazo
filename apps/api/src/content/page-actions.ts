import { createHash } from "node:crypto";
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
  IsolationError,
  offerPageAction,
  readActionsConsent,
  takePageActionOffer,
} from "@rakazo/db";
import { pageActions } from "@rakazo/page-kit/compile";
import { windowCounter } from "../http/window-counter.js";
import { writePageReview } from "./page-collaboration.js";
import { pageToolDeps } from "./page-source.js";
import type { PageToolDeps } from "./page-tool-call.js";
import { PageToolRefused, runPageTool } from "./page-tool-call.js";

const RUN_TIMEOUT_MS = 30_000;
const RUNS_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

const LINK_FIELDS = ["url", "html_url", "htmlUrl", "web_url", "webUrl", "link"];

/** The https address of what a tool made (a row, an event, a message), when its result names one. */
export function resultLink(data: unknown): string | undefined {
  const named = (from: unknown) => {
    if (!from || typeof from !== "object") return undefined;
    for (const field of LINK_FIELDS) {
      const value = (from as Record<string, unknown>)[field];
      if (typeof value !== "string" || value.length > 2048) continue;
      try {
        const url = new URL(value);
        if (url.protocol === "https:") return url.href;
      } catch {}
    }
    return undefined;
  };
  return named(data) ?? named((data as { structuredContent?: unknown } | null)?.structuredContent);
}

const REFUSALS: Record<PageSourceError, string> = {
  not_connected: "Connect the app this action uses, then try again.",
  forbidden: "Your approval rules block this action.",
  too_large: "The action's result was too large.",
  rate_limited: "Too many actions in a minute. Try again soon.",
  failed: "The action could not be done.",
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

/** Names this exact run: who, which page version, which action, and what it will run with. */
function confirmationOf(
  viewer: Actor,
  input: PageActionRequest,
  declared: Declared,
  args: Record<string, unknown>,
) {
  return createHash("sha256")
    .update(
      stableStringify([
        viewer.userId,
        input.pageId,
        input.version,
        input.actionId,
        declared.actions[input.actionId],
        args,
        declared.digest,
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
          const confirmation = confirmationOf(viewer, input, declared, args);
          await offerPageAction(tx, page, viewer.userId, confirmation);
          return {
            label: action.label,
            does: humanizeToolName(action.tool),
            details: Object.entries(args).map(([name, value]) => ({ name, value: shown(value) })),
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
      // Checked and spent under the page lock, so a version published meanwhile or a repeated
      // request finds nothing to run; the connector is called after the lock is released.
      const { action, args } = await writePageReview(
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
          const confirmed =
            confirmationOf(viewer, input, declared, picked.args) === input.confirmation &&
            (await takePageActionOffer(tx, input.pageId, viewer.userId, input.confirmation));
          if (!confirmed) {
            throw new ClientError("CONFLICT", "This action was not confirmed. Review it again.");
          }
          return picked;
        },
        true,
      );
      let data: unknown;
      try {
        data = await runPageTool(
          deps,
          viewer,
          { pageId: input.pageId, what: `action ${input.actionId}`, tool: action.tool },
          args,
          { write: true, timeoutMs: RUN_TIMEOUT_MS },
        );
      } catch (error) {
        if (error instanceof PageToolRefused) {
          throw new ClientError(
            error.code === "forbidden" ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
            REFUSALS[error.code],
          );
        }
        throw error;
      }
      return { ok: true as const, link: resultLink(data) };
    },
  };
}
