// @vitest-environment jsdom

import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../query/rpc";
import { usePageSourceReader } from "./pages";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("drops a reading that lands after the page or its space has changed, and has no reader without a page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pending = deferred<{ value: unknown; asOf: string }>();
  const readSource = vi.fn(() => pending.promise);
  const rpc = { pages: { readSource } } as unknown as RpcClient;
  const late = deferred<{ value: unknown; asOf: string }>();
  const otherRead = vi
    .fn<() => Promise<{ value: unknown; asOf: string }>>()
    .mockResolvedValueOnce({ value: 2, asOf: "x" })
    .mockReturnValueOnce(late.promise);
  const other = { pages: { readSource: otherRead } } as unknown as RpcClient;
  let reader: ReturnType<typeof usePageSourceReader>;
  function Probe({ client, page }: { client: RpcClient; page?: { id: string; version: number } }) {
    reader = usePageSourceReader(client, page);
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Probe client={rpc} />));
  expect(reader).toBeUndefined();

  await act(async () => root.render(<Probe client={rpc} page={{ id: "p1", version: 1 }} />));
  const first = reader!("sales");
  // The viewer opens another page, or another account's space, before the first answer arrives.
  await act(async () => root.render(<Probe client={other} page={{ id: "p2", version: 1 }} />));
  pending.resolve({ value: "Alice's numbers", asOf: "2026-10-31T12:00:00.000Z" });
  expect(await first).toEqual({ error: "failed" });
  expect(await reader!("sales")).toEqual({ value: 2, asOf: "x" });

  const last = reader!("sales");
  await act(async () => root.unmount());
  late.resolve({ value: 3, asOf: "x" });
  expect(await last).toEqual({ error: "failed" });
});
