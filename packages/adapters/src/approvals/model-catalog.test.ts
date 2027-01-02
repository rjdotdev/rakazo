import { expect, it } from "vitest";
import { decisionModel, decisionModelCatalog } from "./decision-models.js";
import { DECISION_MODEL_SPECS } from "./decision-specs.js";

it("resolves every provider descriptor by its id and aliases", () => {
  for (const spec of DECISION_MODEL_SPECS) {
    for (const id of [spec.id, ...(spec.aliases ?? [])]) {
      expect(decisionModel(spec.provider, id), `${spec.provider}/${id}`).toMatchObject({
        provider: spec.provider,
        id: spec.id,
        inputUsdPerMillion: spec.inputUsdPerMillion,
        pricingUrl: spec.pricingUrl,
      });
    }
  }
});

it("keeps protocol IDs provider-scoped and publishes only declared catalog entries", () => {
  expect(decisionModel("openrouter", "jev-latest")).toBeUndefined();
  expect(decisionModel("openrouter", "jev-1.14")).toBeUndefined();
  expect(decisionModel("opencode-go", "typesafe/jev-1.14")).toBeUndefined();
  expect(decisionModel("unknown", "jev-latest")).toBeUndefined();

  const catalog = decisionModelCatalog();
  const published = DECISION_MODEL_SPECS.filter((spec) => spec.catalog);
  expect(catalog.map(({ provider, id }) => ({ provider, id }))).toEqual(
    published.map(({ provider, id }) => ({ provider, id })),
  );
  expect(catalog.some((entry) => entry.provider === "typesafe")).toBe(false);
  for (const entry of catalog) {
    expect(entry.protocol).toBe("decisions");
    // The connection form offers zero data retention only where the catalog says it holds.
    expect(entry.dataRetentionControl).toBe(entry.provider === "openrouter" ? true : undefined);
  }
});
