import { expect, it } from "vitest";
import type { BillingCheck, SessionCheck } from "./access-state";
import { resolveAccessState } from "./access-state";

const err = new Error("boom");

const ALL_SESSIONS: readonly SessionCheck[] = [
  { status: "pending" },
  { status: "sign-in" },
  { status: "sign-up" },
  { status: "self-hosted" },
  { status: "billing" },
  { status: "rejected", error: err },
  { status: "unreachable", error: err },
  { status: "failed", error: err },
];

const ALL_BILLINGS: readonly BillingCheck[] = [
  { status: "pending" },
  { status: "allowed" },
  { status: "blocked" },
  { status: "unreachable", error: err },
  { status: "failed", error: err },
];

it("satisfies safety and optimistic invariants across all 80 state combinations", () => {
  for (const session of ALL_SESSIONS) {
    for (const billing of ALL_BILLINGS) {
      for (const cachedAllowed of [false, true]) {
        const decision = resolveAccessState(session, billing, cachedAllowed);

        // Hard revocations always override cached approval and evict the cache.
        if (session.status === "sign-in" || session.status === "sign-up") {
          expect(decision).toEqual({ state: session.status, cache: "forget" });
          continue;
        }
        if (session.status === "rejected") {
          expect(decision).toEqual({
            state: "error",
            failed: "session",
            error: err,
            cache: "forget",
          });
          continue;
        }
        if (session.status === "billing" && billing.status === "blocked") {
          expect(decision).toEqual({ state: "blocked", cache: "forget" });
          continue;
        }

        // Live approval always allows and persists to cache.
        if (
          session.status === "self-hosted" ||
          (session.status === "billing" && billing.status === "allowed")
        ) {
          expect(decision).toEqual({ state: "allowed", cache: "remember" });
          continue;
        }

        // Non-unreachable server errors always surface without allowing or evicting.
        if (session.status === "failed") {
          expect(decision).toEqual({
            state: "error",
            failed: "session",
            error: err,
            cache: "keep",
          });
          continue;
        }
        if (session.status === "billing" && billing.status === "failed") {
          expect(decision).toEqual({
            state: "error",
            failed: "billing",
            error: err,
            cache: "keep",
          });
          continue;
        }

        // Pending and unreachable states open optimistically if and only if cachedAllowed is true.
        if (cachedAllowed) {
          expect(decision).toEqual({ state: "allowed", cache: "keep" });
        } else {
          expect(decision.state).not.toBe("allowed");
          expect(decision.cache).toBe("keep");
        }
      }
    }
  }
});
