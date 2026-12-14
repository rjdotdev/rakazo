import { encodeExternalLoginReference, encodeLoginSecret } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { secretTools } from "../../runs/tools/run-tools-secrets.js";
import { findSiteLogins, relabelVaultItem, storeBotSecret } from "../bot-secrets.js";
import { fakeDatabase } from "../bot-secrets.test-support.js";
import { EncryptedSecretStore } from "../secrets.js";
import { normalizeSiteAccountOrigin, siteMatchKind } from "./vault-site-match.js";

const scope = { userId: "user-1", spaceId: "space-1" };
const secretStore = new EncryptedSecretStore("test-only-encryption-key");

describe("normalizeSiteAccountOrigin", () => {
  it("normalizes HTTPS URLs and bare hosts to canonical HTTPS origins", () => {
    expect(
      normalizeSiteAccountOrigin("https://App.Tallyhub.Example:443/login?next=/plan#top"),
    ).toBe("https://app.tallyhub.example");
    expect(normalizeSiteAccountOrigin("App.Tallyhub.Example.")).toBe(
      "https://app.tallyhub.example",
    );
    expect(normalizeSiteAccountOrigin("app.tallyhub.example:8443")).toBe(
      "https://app.tallyhub.example:8443",
    );
    expect(normalizeSiteAccountOrigin("localhost:3000")).toBe("https://localhost:3000");
  });

  it.each([
    "",
    "http://app.tallyhub.example",
    "https://app.tallyhub.example@evil.example",
    "co.uk",
    "https://github.io",
    "javascript:alert(1)",
    "ledgerly",
    "not a url",
    "https://bad..example.com",
  ])("rejects unsafe or non-site input %j", (input) => {
    expect(normalizeSiteAccountOrigin(input)).toBeUndefined();
  });
});

describe("siteMatchKind", () => {
  it("classifies exact origins, alsoOn origins, related hosts, and rejects unrelated or cross-port loopback/IP matches", () => {
    expect(
      siteMatchKind("https://app.tallyhub.example/login", "https://app.tallyhub.example"),
    ).toBe("exact");
    expect(
      siteMatchKind("app.tallyhub.example", "https://www.tallyhub.example", [
        "https://app.tallyhub.example",
      ]),
    ).toBe("exact");
    expect(
      siteMatchKind("https://auth.tallyhub.example/oauth", "https://www.tallyhub.example"),
    ).toBe("related");
    expect(siteMatchKind("https://app.acme.co.uk/sign-in", "https://www.acme.co.uk")).toBe(
      "related",
    );
    expect(siteMatchKind("https://docs.alice.github.io", "https://alice.github.io")).toBe(
      "related",
    );

    // Tenant isolation, lookalikes, homoglyphs, and cross-port loopback/IP must not match.
    expect(siteMatchKind("https://bob.github.io", "https://alice.github.io")).toBeNull();
    expect(siteMatchKind("https://evil-tallyhub.example", "https://tallyhub.example")).toBeNull();
    expect(siteMatchKind("https://www.exаmple.test", "https://www.example.test")).toBeNull();
    expect(siteMatchKind("https://localhost:3000/login", "https://localhost:3000")).toBe("exact");
    expect(siteMatchKind("https://localhost:4000", "https://localhost:3000")).toBeNull();
    expect(siteMatchKind("https://203.0.113.7:8443", "https://203.0.113.7")).toBeNull();
  });
});

describe("findSiteLogins", () => {
  const saveLogin = (
    db: ReturnType<typeof fakeDatabase>,
    name: string,
    origin: string,
    options: {
      alsoOn?: string[];
      title?: string;
      note?: string;
      password?: string;
      otp?: string;
    } = {},
  ) =>
    storeBotSecret({
      prisma: db.prisma,
      secretStore,
      scope,
      destination: { name, origin, auth: { type: "login" } },
      plaintext: encodeLoginSecret({
        fields: [
          { label: "Email", value: `${name}@home.example`, hidden: false },
          { label: "Password", value: options.password ?? `secret-pw-${name}`, hidden: true },
        ],
        ...(options.otp ? { otp: options.otp } : {}),
      }),
      alsoOn: options.alsoOn,
      title: options.title,
      note: options.note,
    });

  it("separates exact and related logins, excludes non-logins and unrelated sites, and never leaks values", async () => {
    const db = fakeDatabase();
    await saveLogin(db, "tally_also", "https://portal.tallyhub.example", {
      alsoOn: ["https://app.tallyhub.example"],
      password: "do-not-leak-also-pw",
    });
    await saveLogin(db, "tally_exact", "https://app.tallyhub.example", {
      title: "Tallyhub Work",
      note: "Team workspace",
      password: "do-not-leak-exact-pw",
      otp: "JBSWY3DPEHPK3PXP",
    });
    await saveLogin(db, "tally_www", "https://www.tallyhub.example", {
      password: "do-not-leak-www-pw",
    });
    await saveLogin(db, "other_site", "https://other.example");
    await saveLogin(db, "alice_pages", "https://alice.github.io");
    await storeBotSecret({
      prisma: db.prisma,
      secretStore,
      scope,
      destination: {
        name: "tally_api",
        origin: "https://app.tallyhub.example",
        auth: { type: "bearer" },
      },
      plaintext: "do-not-leak-api-token",
    });
    await storeBotSecret({
      prisma: db.prisma,
      secretStore,
      scope,
      destination: {
        name: "tally_provider",
        origin: "https://auth.tallyhub.example",
        auth: { type: "login" },
      },
      plaintext: encodeExternalLoginReference({
        v: 1,
        connection: "conn1",
        item: "item-9",
        fields: [
          { label: "Email", hidden: false },
          { label: "Password", hidden: true },
        ],
        code: true,
      }),
      credentialProvider: true,
    });

    const found = await findSiteLogins(
      db.prisma,
      secretStore,
      scope,
      "https://app.tallyhub.example/sign-in?from=home",
    );
    expect(found).toEqual({
      origin: "https://app.tallyhub.example",
      site: "tallyhub.example",
      exact: [
        {
          name: "tally_exact",
          origin: "https://app.tallyhub.example",
          auth: { type: "login" },
          authenticatorCode: true,
          title: "Tallyhub Work",
          note: "Team workspace",
        },
        {
          name: "tally_also",
          origin: "https://portal.tallyhub.example",
          auth: { type: "login" },
          alsoOn: ["https://app.tallyhub.example"],
        },
      ],
      related: [
        {
          name: "tally_provider",
          origin: "https://auth.tallyhub.example",
          auth: { type: "login" },
          source: "provider",
          fields: ["Email", "Password"],
          authenticatorCode: true,
        },
        {
          name: "tally_www",
          origin: "https://www.tallyhub.example",
          auth: { type: "login" },
        },
      ],
    });
    const serialized = JSON.stringify(found);
    for (const secret of [
      "do-not-leak-exact-pw",
      "do-not-leak-also-pw",
      "do-not-leak-www-pw",
      "do-not-leak-api-token",
      "JBSWY3DPEHPK3PXP",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(await findSiteLogins(db.prisma, secretStore, scope, "https://bob.github.io")).toEqual({
      origin: "https://bob.github.io",
      site: "bob.github.io",
      exact: [],
      related: [],
    });
  });

  it("hides blocked and other-bot logins and rejects invalid site input", async () => {
    const db = fakeDatabase();
    await saveLogin(db, "blocked_login", "https://app.tallyhub.example");
    await saveLogin(db, "other_bot_login", "https://www.tallyhub.example");
    await relabelVaultItem(db.prisma, scope, "blocked_login", { policy: "off" });
    await relabelVaultItem(db.prisma, scope, "other_bot_login", {
      bots: { allBots: false, botIds: ["bot-2"] },
    });

    expect(
      await findSiteLogins(
        db.prisma,
        secretStore,
        { ...scope, botId: "bot-1" },
        "https://app.tallyhub.example",
      ),
    ).toEqual({
      origin: "https://app.tallyhub.example",
      site: "tallyhub.example",
      exact: [],
      related: [],
    });
    expect(
      await findSiteLogins(
        db.prisma,
        secretStore,
        { ...scope, botId: "bot-2" },
        "https://app.tallyhub.example",
      ),
    ).toMatchObject({
      exact: [],
      related: [{ name: "other_bot_login", origin: "https://www.tallyhub.example" }],
    });
    expect(await findSiteLogins(db.prisma, secretStore, scope, "http://example.com")).toEqual({
      error: expect.stringContaining("HTTPS site"),
    });
  });

  it("routes list_secrets with site to findSiteLogins and without site to the full list", async () => {
    const db = fakeDatabase();
    await saveLogin(db, "tally_exact", "https://app.tallyhub.example");
    await saveLogin(db, "other_site", "https://other.example");
    const callTool = (args: Record<string, unknown>) =>
      secretTools.list_secrets!(
        {
          deps: { prisma: db.prisma, secretStore },
          run: { ...scope, id: "run-1" },
        } as never,
        { args } as never,
      );

    expect(await callTool({ site: "https://app.tallyhub.example/login" })).toEqual({
      origin: "https://app.tallyhub.example",
      site: "tallyhub.example",
      exact: [
        { name: "tally_exact", origin: "https://app.tallyhub.example", auth: { type: "login" } },
      ],
      related: [],
    });
    expect(await callTool({})).toEqual([
      { name: "other_site", origin: "https://other.example", auth: { type: "login" } },
      { name: "tally_exact", origin: "https://app.tallyhub.example", auth: { type: "login" } },
    ]);
    expect(await callTool({ site: 123 })).toEqual({
      error: expect.stringContaining("HTTPS site"),
    });
  });
});
