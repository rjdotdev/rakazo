import type { ComputerRef } from "@rakazo/adapter-kit";
import { RELEASED_CONTROL } from "@rakazo/core";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { failedProvision } from "./computer-recovery.js";

const SEED = 20261215;
const RUNS = 200;

const computerStateArb = fc.constantFrom(
  "booting",
  "running",
  "stopped",
  "suspended",
  "error",
  "quarantined",
);

const refArb: fc.Arbitrary<ComputerRef> = fc.record({
  id: fc.constantFrom("m1", "m2"),
  botId: fc.constant("bot-1"),
  providerRef: fc.constantFrom("ref-a", "ref-b"),
  kind: fc.constantFrom("docker", "boat", "e2b"),
  fresh: fc.option(fc.boolean(), { nil: undefined }),
  ownConnection: fc.option(fc.boolean(), { nil: undefined }),
});

const existingArb = fc.record({
  state: computerStateArb,
  providerRef: fc.option(fc.constantFrom("ref-a", "ref-b"), { nil: null }),
  kind: fc.constantFrom("docker", "boat", "e2b"),
  restorePending: fc.boolean(),
});

const failedProvisionInputArb = fc.record({
  provisioned: fc.option(refArb, { nil: undefined }),
  reconnecting: fc.boolean(),
  pendingRevoke: fc.boolean(),
  incomplete: fc.boolean(),
  damaged: fc.boolean(),
  unsafeStop: fc.boolean(),
  rollbackFailed: fc.boolean(),
});

describe("computer recovery invariants (property)", () => {
  it("damaged or unsafe stop failures always quarantine and never leave a machine running", async () => {
    await fc.assert(
      fc.property(existingArb, failedProvisionInputArb, (existing, input) => {
        const result = failedProvision(existing, input);
        const mustQuarantine =
          input.damaged || ((input.reconnecting || input.rollbackFailed) && input.unsafeStop);

        if (mustQuarantine) {
          expect(result.data.state).toBe("quarantined");
        }
        if (input.incomplete || input.damaged) {
          expect(result.data.restorePending).toBe(true);
        }
        if (input.reconnecting && (input.incomplete || existing.restorePending)) {
          expect(result.data.state).not.toBe("running");
        }
        expect(result.releaseControl).toBe(input.damaged && !input.rollbackFailed);
        if (result.releaseControl) {
          expect(result.data).toMatchObject(RELEASED_CONTROL);
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});
