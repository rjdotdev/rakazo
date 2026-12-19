import { createHash, randomBytes } from "node:crypto";
import { stableStringify } from "@rakazo/adapters";
import type {
  Actor,
  PageActionPreview,
  PageActionRequest,
  PageActionRunInput,
  PageSourceError,
} from "@rakazo/contracts";
import { pageActionArgs } from "@rakazo/contracts";
import { ClientError, humanizeToolName } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, writePageGrant } from "@rakazo/db";
import { pageActions } from "@rakazo/page-kit/compile";
import { windowCounter } from "../http/window-counter.js";
import { readPageReview, writePageReview } from "./page-collaboration.js";
import { pageToolDeps } from "./page-source.js";
import type { PageToolDeps } from "./page-tool-call.js";
import { PageToolRefused, resolvePageTool } from "./page-tool-call.js";

const REFUSALS: Record<PageSourceError, string> = {
  not_connected: "Connect the app this action uses, then try again.",
  forbidden: "Your approval rules block this action.",
  too_large: "The action's result was too large.",
  rate_limited: "Too many actions in a minute. Try again soon.",
  failed: "The action could not be done.",
};
const uncertain = "This action may not have finished. Check the connected app before trying again.";
const digest = (value: unknown) =>
  createHash("sha256").update(stableStringify(value)).digest("hex");
type Version = Pick<PageActionRequest, "pageId" | "version">;

function checkVersion(page: { currentVersion: number }, input: Version) {
  if (page.currentVersion !== input.version)
    throw new ClientError("CONFLICT", "The page changed. Reopen it before using its actions.");
}

export function pageActionRunner(deps: {
  prisma: PrismaClient;
  connectors: PageToolDeps["connector"];
}) {
  const { prisma } = deps;
  const tools = pageToolDeps(deps);
  const runs = windowCounter(60_000);

  async function declaration(viewer: Actor, input: Version) {
    return readPageReview(
      prisma,
      viewer,
      input.pageId,
      async (tx, { page }) => {
        checkVersion(page, input);
        const stored = await tx.pageVersion.findUnique({
          where: { pageId_version: { pageId: input.pageId, version: input.version } },
          select: { source: true },
        });
        if (!stored) throw new IsolationError();
        const actions = pageActions(stored.source);
        if (!Object.keys(actions).length)
          throw new ClientError("NOT_FOUND", "This page offers no actions.");
        return { actions, actionsConsent: digest(actions) };
      },
      true,
    );
  }

  async function resolve(viewer: Actor, input: PageActionRequest, confirmation: string) {
    const { actions, actionsConsent } = await declaration(viewer, input);
    const { pageId, version, actionId } = input;
    const action = Object.hasOwn(actions, actionId) ? actions[actionId] : undefined;
    if (!action) throw new ClientError("NOT_FOUND", "This page does not offer that action.");
    const built = pageActionArgs(action, input.values);
    if ("error" in built) throw new ClientError("BAD_REQUEST", built.error);
    const { args } = built;
    try {
      const tool = await resolvePageTool(
        tools,
        viewer,
        { pageId, what: `action ${actionId}`, tool: action.tool },
        args,
        { write: true, timeoutMs: 30_000, executionId: `page-action:${pageId}:${confirmation}` },
      );
      const request = digest([viewer.userId, pageId, action.tool, args, tool.identity]);
      const offer = digest([request, version, actionId, actionsConsent, confirmation]);
      return { actions, actionsConsent, action, args, tool, offer, request };
    } catch (error) {
      if (!(error instanceof PageToolRefused)) throw error;
      throw new ClientError(
        error.code === "forbidden" ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
        REFUSALS[error.code],
      );
    }
  }

  return {
    async preview(viewer: Actor, input: PageActionRequest): Promise<PageActionPreview> {
      const confirmation = randomBytes(32).toString("hex");
      const { actions, actionsConsent, action, args, tool, offer, request } = await resolve(
        viewer,
        input,
        confirmation,
      );
      const grant = await writePageReview(
        prisma,
        viewer,
        input.pageId,
        (tx, { page }) => {
          checkVersion(page, input);
          return writePageGrant(tx, page, viewer.userId, { actionConfirmation: offer });
        },
        true,
      );
      const account = tool.accounts.length ? ` (${tool.accounts.join(", ")})` : "";
      const pending = grant.actionReceipts.some((receipt) => receipt.startsWith(`${request}:`));
      return {
        label: action.label,
        does: `${tool.label}${account}${pending ? ` — ${uncertain}` : ""}`,
        details: Object.entries(args).map(([name, value]) => ({
          name: humanizeToolName(name),
          value: typeof value === "string" ? value : JSON.stringify(value),
        })),
        confirmation,
        consent:
          grant.actionsConsent === actionsConsent
            ? null
            : Object.values(actions).map(({ label, tool }) => ({
                label,
                does: humanizeToolName(tool),
              })),
      };
    },
    async allow(viewer: Actor, input: Version) {
      const { actionsConsent } = await declaration(viewer, input);
      await writePageReview(
        prisma,
        viewer,
        input.pageId,
        (tx, { page }) => {
          checkVersion(page, input);
          return writePageGrant(tx, page, viewer.userId, { actionsConsent });
        },
        true,
      );
      return { ok: true as const };
    },
    async run(viewer: Actor, input: PageActionRunInput) {
      const { pageId } = input;
      const { userId } = viewer;
      if (runs(`${viewer.spaceId}:${userId}:${pageId}`) > 20)
        throw new ClientError("TOO_MANY_REQUESTS", REFUSALS.rate_limited);
      const { tool, offer, actionsConsent, request } = await resolve(
        viewer,
        input,
        input.confirmation,
      );
      const where = { pageId_userId: { pageId, userId } };
      const started = `${request}:${offer}`;
      const execute = await writePageReview(
        prisma,
        viewer,
        pageId,
        async (tx, { page }) => {
          checkVersion(page, input);
          const grant = await tx.pageReaderState.findUnique({
            where,
            select: { actionsConsent: true, actionConfirmation: true, actionReceipts: true },
          });
          if (grant?.actionsConsent !== actionsConsent)
            throw new ClientError("FORBIDDEN", "Allow this page's actions before running one.");
          if (grant.actionConfirmation !== offer)
            throw new ClientError("CONFLICT", "This action was not confirmed. Review it again.");
          if (grant.actionReceipts.includes(offer)) return false;
          if (grant.actionReceipts.includes(started)) throw new ClientError("CONFLICT", uncertain);
          await tx.pageReaderState.update({
            where,
            data: { actionReceipts: [started, ...grant.actionReceipts.slice(0, 63)] },
          });
          return true;
        },
        true,
      );
      if (execute) {
        try {
          await tool.execute();
          await writePageReview(
            prisma,
            viewer,
            pageId,
            async (tx) => {
              const { actionReceipts } = await tx.pageReaderState.findUniqueOrThrow({
                where,
                select: { actionReceipts: true },
              });
              await tx.pageReaderState.update({
                where,
                data: { actionReceipts: actionReceipts.map((r) => (r === started ? offer : r)) },
              });
            },
            true,
          );
        } catch {
          throw new ClientError("SERVICE_UNAVAILABLE", uncertain);
        }
      }
      return { ok: true as const };
    },
  };
}
