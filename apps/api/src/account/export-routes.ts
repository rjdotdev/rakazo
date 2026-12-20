import type { Auth } from "@rakazo/auth";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import type { Hono } from "hono";
import type { isTrustedOrigin } from "../auth/trusted-origins.js";
import { mountBotsExportRoute } from "../bots/bot-export.js";
import type { AppEnv } from "../env.js";
import { mountMailEmlRoute } from "../routes/mail.js";
import type { AccountExportStores } from "./account-export.js";
import { mountAccountExportRoute } from "./account-export.js";
import { mountAuditExportRoute } from "./audit-export.js";

/**
 * The downloads: a whole account, an organization's audit log, a Space's chosen bots, and an
 * email message exported as `.eml`.
 */
export function mountExportRoutes(
  app: Hono,
  deps: AccountExportStores & {
    prisma: PrismaClient;
    auth: Pick<
      Auth,
      | "readAccountExportToken"
      | "spendAccountExportToken"
      | "issueBotsExportToken"
      | "consumeBotsExportToken"
    >;
    sessionActor: (request: Request) => Promise<Actor | null>;
    requestSession: (
      request: Request,
    ) => Promise<{ actor: Actor; spacePaused?: boolean; userLabs?: string[] } | null>;
    env: Pick<AppEnv, "inboundEmail" | "deploymentLabs"> & Parameters<typeof isTrustedOrigin>[1];
  },
): void {
  mountAccountExportRoute(app, deps);
  mountAuditExportRoute(app, deps);
  mountBotsExportRoute(app, deps);
  mountMailEmlRoute(
    app,
    {
      prisma: deps.prisma,
      artifacts: deps.artifacts,
      env: {
        inboundEmailDomain: deps.env.inboundEmail?.domain,
        deploymentLabs: deps.env.deploymentLabs,
      },
    },
    deps.requestSession,
    deps.env,
  );
}
