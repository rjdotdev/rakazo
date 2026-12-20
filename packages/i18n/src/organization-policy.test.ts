import { i18n } from "@lingui/core";
import { beforeAll, expect, it } from "vitest";
import { organizationPolicyRows } from "./organization-policy.js";

beforeAll(() => i18n.activate("en"));

it("includes the Phone calls policy switch", () => {
  const rows = organizationPolicyRows({
    allowGuests: true,
    allowPersonalMcp: true,
    allowCustomApis: true,
    allowPersonalPlugins: true,
    allowPersonalModels: true,
    allowNeverAsk: true,
    allowPermanentApprovals: true,
    allowPhoneCalls: false,
  });
  expect(rows).toContainEqual({
    key: "allowPhoneCalls",
    label: "Phone calls",
    allowed: false,
  });
});
