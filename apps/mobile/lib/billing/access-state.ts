export type SessionCheck =
  | { status: "pending" }
  | { status: "sign-in" }
  | { status: "sign-up" }
  | { status: "self-hosted" }
  | { status: "billing" }
  | { status: "rejected"; error: unknown }
  | { status: "unreachable"; error: Error }
  | { status: "failed"; error: Error };

export type BillingCheck =
  | { status: "pending" }
  | { status: "allowed" }
  | { status: "blocked" }
  | { status: "unreachable"; error: Error }
  | { status: "failed"; error: Error };

type AccessDecision =
  | { state: "loading"; cache: "keep" }
  | { state: "allowed"; cache: "keep" | "remember" }
  | { state: "blocked"; cache: "forget" }
  | { state: "sign-in"; cache: "forget" }
  | { state: "sign-up"; cache: "forget" }
  | { state: "error"; failed: "session" | "billing"; error: unknown; cache: "keep" | "forget" };

/**
 * Pure access-gate state machine combining live `me` / `billing/status` checks with the
 * locally cached approval flag. Live rejections and paywall blocks always override the cache;
 * pending and unreachable states stay allowed only when a cached approval exists.
 */
export function resolveAccessState(
  session: SessionCheck,
  billing: BillingCheck,
  cachedAllowed: boolean,
): AccessDecision {
  switch (session.status) {
    case "sign-in":
      return { state: "sign-in", cache: "forget" };
    case "sign-up":
      return { state: "sign-up", cache: "forget" };
    case "rejected":
      return { state: "error", failed: "session", error: session.error, cache: "forget" };
    case "failed":
      return { state: "error", failed: "session", error: session.error, cache: "keep" };
    case "pending":
      return cachedAllowed
        ? { state: "allowed", cache: "keep" }
        : { state: "loading", cache: "keep" };
    case "unreachable":
      return cachedAllowed
        ? { state: "allowed", cache: "keep" }
        : { state: "error", failed: "session", error: session.error, cache: "keep" };
    case "self-hosted":
      return { state: "allowed", cache: "remember" };
    case "billing":
      switch (billing.status) {
        case "allowed":
          return { state: "allowed", cache: "remember" };
        case "blocked":
          return { state: "blocked", cache: "forget" };
        case "pending":
          return cachedAllowed
            ? { state: "allowed", cache: "keep" }
            : { state: "loading", cache: "keep" };
        case "unreachable":
          return cachedAllowed
            ? { state: "allowed", cache: "keep" }
            : { state: "error", failed: "billing", error: billing.error, cache: "keep" };
        case "failed":
          return { state: "error", failed: "billing", error: billing.error, cache: "keep" };
      }
  }
}
