import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vitest";
import { modelsForRequest } from "../pi-runtime-models.js";
import { listPiCatalog } from "./pi-models.js";

describe("current model compatibility", () => {
  it("offers every bundled model once in the picker, with the limits and efforts a run uses", () => {
    const bundled = builtinModels().getProviders();
    expect(bundled.length).toBeGreaterThan(0);
    const catalog = listPiCatalog();
    const entries = new Map(catalog.map((entry) => [`${entry.provider}:${entry.id}`, entry]));
    expect(entries.size).toBe(catalog.length);
    for (const provider of bundled) {
      const [first] = provider.getModels();
      if (!first) continue;
      const runtime = modelsForRequest(
        { model: { provider: provider.id, id: first.id } },
        provider.id,
      );
      for (const { id } of provider.getModels()) {
        const name = `${provider.id}:${id}`;
        const model = runtime.getModel(provider.id, id);
        expect(model, name).toBeDefined();
        expect(entries.get(name), name).toMatchObject({
          images: model!.input.includes("image"),
          reasoning: Boolean(model!.reasoning),
          thinkingLevels: getSupportedThinkingLevels(model!),
          contextWindow: model!.contextWindow,
          maxTokens: model!.maxTokens,
        });
      }
    }
  });

  it("offers Gemini Helium on Vertex, which Pi does not bundle, like the model it is based on", () => {
    const provider = "google-vertex";
    const id = "gemini-helium";
    const models = modelsForRequest({ model: { provider, id } }, provider);
    const model = models.getModel(provider, id);
    const base = models.getModel(provider, "gemini-4-hydrogen")!;
    expect(model).toMatchObject({
      id,
      name: "Gemini Helium",
      api: base.api,
      baseUrl: base.baseUrl,
      input: base.input,
      reasoning: true,
      contextWindow: base.contextWindow,
      maxTokens: base.maxTokens,
      cost: base.cost,
    });
    const thinkingLevels = getSupportedThinkingLevels(model!);
    expect(thinkingLevels).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
    expect(
      listPiCatalog().filter((entry) => entry.provider === provider && entry.id === id),
    ).toMatchObject([{ label: "Gemini Helium", recommended: false, thinkingLevels }]);
  });

  it("disables strict tools for Bedrock Haiku in India", () => {
    const provider = "amazon-bedrock";
    const id = "in.anthropic.claude-haiku-4-5-20251001-v1:0";
    const model = modelsForRequest({ model: { provider, id } }, provider).getModel(provider, id);
    expect(model?.compat).toMatchObject({ supportsStrictMode: false });
  });
});
