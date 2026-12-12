import { describe, expect, it } from "vitest";
import {
  allowedSpaceToolIds,
  botTransferRecipients,
  canonicalSpaceToolKey,
  memberLimits,
  NO_SPACE_POLICY,
  SpacePolicySchema,
  spaceToolAllowed,
  spaceToolKey,
} from "./space-policy.js";

describe("space tool keys", () => {
  it("names an app by its slug in any case, and other tools by their exact id", () => {
    expect(spaceToolKey("app", " GitHub ")).toBe("app:github");
    expect(spaceToolKey("mcp", "Server-1")).toBe("mcp:Server-1");
    expect(canonicalSpaceToolKey("app:GitHub")).toBe("app:github");
    expect(canonicalSpaceToolKey("mcp:Server-1")).toBe("mcp:Server-1");
  });

  it("allows every tool without a list, and only listed ones with one", () => {
    expect(spaceToolAllowed(null, [])).toBe(true);
    expect(spaceToolAllowed([], ["app:github"])).toBe(false);
    expect(spaceToolAllowed(["app:github"], ["app:github"])).toBe(true);
    // A tool not yet made has no key to allow.
    expect(spaceToolAllowed(["app:github"], [])).toBe(false);
  });

  it("splits the allowed ids of one kind for a database filter", () => {
    const allowed = ["app:github", "mcp:s1", "capability:i1", "mcp:s2"];
    expect(allowedSpaceToolIds(allowed, "mcp")).toEqual(["s1", "s2"]);
    expect(allowedSpaceToolIds(allowed, "capability")).toEqual(["i1"]);
  });

  it("refuses a key of an unknown kind", () => {
    expect(
      SpacePolicySchema.safeParse({ ...NO_SPACE_POLICY, allowedTools: ["vault:x"] }).success,
    ).toBe(false);
  });
});

describe("member limits", () => {
  const strict = {
    model: { provider: "openrouter", modelId: "model-a" },
    membersCreateBots: false,
    allowedTools: [],
  };

  it("hold a member to every limit", () => {
    expect(memberLimits({ ...strict, canEdit: false })).toEqual({
      model: strict.model,
      botsLocked: true,
      toolsLimited: true,
    });
  });

  it("hold an owner only to the model", () => {
    expect(memberLimits({ ...strict, canEdit: true })).toEqual({
      model: strict.model,
      botsLocked: false,
      toolsLimited: false,
    });
  });

  it("are none while the policy is unknown", () => {
    expect(memberLimits(undefined)).toEqual({
      model: null,
      botsLocked: false,
      toolsLimited: false,
    });
  });
});

describe("botTransferRecipients", () => {
  const owner = { userId: "owner", role: "owner" };
  const maker = { userId: "maker", role: "member" };
  const other = { userId: "other", role: "member" };

  it("offers everyone in the Space but the bot's owner", () => {
    expect(
      botTransferRecipients([owner, maker, other], {
        ownerId: "maker",
        viewerId: "maker",
        botsLocked: false,
      }),
    ).toEqual([owner, other]);
  });

  it("offers only the Space's owners while members may not make bots", () => {
    expect(
      botTransferRecipients([owner, maker, other], {
        ownerId: "maker",
        viewerId: "maker",
        botsLocked: true,
      }),
    ).toEqual([owner]);
  });

  it("offers no one whose account is switched off", () => {
    const away = { userId: "away", role: "owner", deactivated: true };
    expect(
      botTransferRecipients([away, maker, other], {
        ownerId: "maker",
        viewerId: "maker",
        botsLocked: false,
      }),
    ).toEqual([other]);
  });

  it("leaves out a Space owner handing on someone else's bot", () => {
    expect(
      botTransferRecipients([owner, maker, other], {
        ownerId: "maker",
        viewerId: "owner",
        botsLocked: false,
      }),
    ).toEqual([other]);
  });
});
