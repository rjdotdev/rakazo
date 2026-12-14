import type { RakazoDesktopPointAskState } from "@rakazo/contracts";
import { expect, it, vi } from "vitest";
import { pointSendInput } from "./point-ask-send";

const source = { app: "Maps", role: "region", label: "Maps" } as const;
const crop = "data:image/png;base64,AA==";
const picked = (keys: string[]) =>
  ({
    session: 4,
    phase: "composing",
    botId: "bot",
    sources: keys.map((key) => ({ key, source, crop })),
  }) satisfies RakazoDesktopPointAskState;

function sender(fail?: number) {
  let count = 0;
  const upload = vi.fn(async () => {
    if (++count === fail) throw new Error("offline");
    return { id: `artifact-${count}` };
  });
  const remove = vi.fn(async () => {});
  const send = (keys: string[], live: () => boolean) =>
    pointSendInput(picked(keys), "bot", "thread", null, live, { upload, remove } as never);
  return { upload, remove, send };
}

it("removes the only crop when the chat changed while it was uploading", async () => {
  const { upload, remove, send } = sender();
  expect(await send(["a"], () => !upload.mock.calls.length)).toBeUndefined();
  expect(remove.mock.calls).toEqual([[{ artifactId: "artifact-1" }]]);
});

it("removes the crops already uploaded when a later upload fails", async () => {
  const { remove, send } = sender(2);
  await expect(send(["a", "b", "c"], () => true)).rejects.toThrow("offline");
  expect(remove.mock.calls).toEqual([[{ artifactId: "artifact-1" }]]);
});

it("sends each crop as its own file and removes none", async () => {
  const { remove, send } = sender();
  expect(await send(["a", "b"], () => true)).toEqual([
    { ...source, imageArtifactId: "artifact-1" },
    { ...source, imageArtifactId: "artifact-2" },
  ]);
  expect(remove).not.toHaveBeenCalled();
});
