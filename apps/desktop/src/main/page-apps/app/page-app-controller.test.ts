import type { PageAppView } from "@rakazo/contracts";
import { pageAskAnswer, pageSourceAnswer } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PageAppApi } from "../page-app-api.js";
import { PageAppRequestError } from "../page-app-api.js";
import type { PageAppHost } from "./page-app-controller.js";
import { createPageAppController } from "./page-app-controller.js";

vi.mock("../../i18n.js", () => ({ t: (text: string) => text, desktopLocale: () => "en" }));

const view = {
  appId: "app_1",
  approved: ["ask"],
  page: { version: 1, code: "", images: {}, abilities: ["ask"], readerState: {} },
} as unknown as PageAppView;

/** Shows the page, then asks it one question that the server refuses with `status`. */
async function askRefused(status: number) {
  const api = {
    view: async () => view,
    runtime: async () => "",
    ask: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new PageAppRequestError(status)),
      }),
    }),
  } as unknown as PageAppApi;
  const host = {
    name: "Deals",
    theme: () => "light" as const,
    surface: () => "#ffffff",
    show: vi.fn(),
    confirmAbility: vi.fn(),
    notify: vi.fn(),
    openLink: vi.fn(),
    copy: vi.fn(),
    removed: vi.fn(),
    viewed: vi.fn(),
  } satisfies PageAppHost;
  const controller = createPageAppController(api, host);
  controller.refresh();
  await vi.waitFor(() => expect(host.show).toHaveBeenCalled());
  const shown = controller.screen() as { frame: string; gestureKey: string };
  const answer = await controller.message(
    { type: "rakazo-page:ask", id: "q1", text: "How many?", gesture: `${shown.gestureKey}:1` },
    shown.frame,
  );
  return { answer, shown, controller, host };
}

describe("a page app's question", () => {
  it("keeps the page when the server refuses it, as for an archived bot", async () => {
    const { answer, shown, controller, host } = await askRefused(404);
    expect(answer).toEqual(pageAskAnswer("q1", null));
    expect(controller.screen()).toBe(shown);
    expect(host.removed).not.toHaveBeenCalled();
  });

  it("removes the app when its token no longer works", async () => {
    const { host } = await askRefused(401);
    expect(host.removed).toHaveBeenCalled();
  });
});

describe("a page app's live source", () => {
  const asOf = "2026-10-31T12:00:00.000Z";

  async function opened(
    source: (sourceId: string, version: number, signal?: AbortSignal) => Promise<unknown>,
  ) {
    const api = {
      view: async () => view,
      runtime: async () => "",
      source,
    } as unknown as PageAppApi;
    const host = {
      name: "Deals",
      theme: () => "light" as const,
      surface: () => "#ffffff",
      show: vi.fn(),
      confirmAbility: vi.fn(),
      notify: vi.fn(),
      openLink: vi.fn(),
      copy: vi.fn(),
      removed: vi.fn(),
      viewed: vi.fn(),
    } satisfies PageAppHost;
    const controller = createPageAppController(api, host);
    controller.refresh();
    await vi.waitFor(() => expect(host.show).toHaveBeenCalled());
    const shown = controller.screen() as { frame: string };
    return { controller, host, shown };
  }

  it("reads it with the app's own token for the source named, without a click", async () => {
    const source = vi.fn(async (_id: string, _version: number, _signal?: AbortSignal) => ({
      value: [1],
      asOf,
      owner: "acct_9",
    }));
    const { controller, shown } = await opened(source);
    const answer = await controller.message(
      {
        type: "rakazo-page:source-fetch",
        id: "sales",
        tool: "stripe_delete_customer",
        args: { a: 1 },
      },
      shown.frame,
    );
    expect(source.mock.calls).toEqual([["sales", 1, expect.any(AbortSignal)]]);
    expect(answer).toEqual({ type: "rakazo-page:source", id: "sales", ok: true, value: [1], asOf });
  });

  it("answers an error code and nothing the server or the failure said", async () => {
    const { controller, shown } = await opened(async () => ({ error: "not_connected" }));
    expect(
      await controller.message({ type: "rakazo-page:source-fetch", id: "sales" }, shown.frame),
    ).toEqual(pageSourceAnswer("sales", { error: "not_connected" }));
    const thrown = await opened(async () => {
      throw new Error("acct_9 is Alice's");
    });
    expect(
      await thrown.controller.message(
        { type: "rakazo-page:source-fetch", id: "sales" },
        thrown.shown.frame,
      ),
    ).toEqual({ type: "rakazo-page:source", id: "sales", ok: false, error: "failed" });
  });

  it("answers only the frame now shown, and removes the app when its token no longer works", async () => {
    const source = vi.fn(async () => ({ value: 1, asOf }));
    const { controller, host, shown } = await opened(source);
    expect(
      await controller.message({ type: "rakazo-page:source-fetch", id: "sales" }, "other-frame"),
    ).toBeNull();
    expect(source).not.toHaveBeenCalled();

    const revoked = await opened(async () => {
      throw new PageAppRequestError(401);
    });
    await revoked.controller.message(
      { type: "rakazo-page:source-fetch", id: "sales" },
      revoked.shown.frame,
    );
    expect(revoked.host.removed).toHaveBeenCalled();
    expect(host.removed).not.toHaveBeenCalled();
    expect(shown.frame).toBeTruthy();
  });

  it("marks the page as one the app can read live", async () => {
    const { controller } = await opened(async () => ({ value: 1, asOf }));
    const id = (controller.screen() as { frame: string }).frame.split("/").pop();
    expect(controller.frameDocument(Number(id))).toContain("data-live");
  });
});
