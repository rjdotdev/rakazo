import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo, TcpNetConnectOpts } from "node:net";
import net from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { createCheckedProxyDispatcher } from "./proxy-dispatcher.js";
import { dispatcherFetch } from "./undici-fetch.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("gives each address of a connect longer than Node's default before trying the next", async () => {
  for (const name of ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"])
    vi.stubEnv(name, "");
  const server = createServer((_request, response) => response.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const connect = vi.spyOn(net, "connect");
  const dispatcher = createCheckedProxyDispatcher(
    async () => [{ address: "127.0.0.1", family: 4 }],
    () => {},
  );
  try {
    const response = await dispatcherFetch(`http://connector.example:${port}/`, {
      dispatcher,
    } as RequestInit);
    expect(await response.text()).toBe("ok");
    // The spy is typed from the last overload, `connect(path)`; undici passes options.
    const options = connect.mock.calls[0]?.[0] as unknown as TcpNetConnectOpts;
    expect(options.autoSelectFamilyAttemptTimeout).toBeGreaterThan(
      net.getDefaultAutoSelectFamilyAttemptTimeout(),
    );
  } finally {
    await dispatcher.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

it.each(["direct", "through a proxy"])(
  "trusts the added CAs for the destination only when asked (%s)",
  async (route) => {
    for (const name of [
      "http_proxy",
      "HTTP_PROXY",
      "https_proxy",
      "HTTPS_PROXY",
      "no_proxy",
      "NO_PROXY",
    ])
      vi.stubEnv(name, "");
    const [ca, cert, key] = [
      ...readFileSync(
        new URL("../computers/trusted-ca-test-certificates.pem", import.meta.url),
        "utf8",
      ).matchAll(/-----BEGIN [A-Z ]+-----[^-]+-----END [A-Z ]+-----/g),
    ].map(([block]) => block);
    const server = createHttpsServer({ cert, key }, (_request, response) => response.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    // A plain CONNECT proxy, as a company proxy in front of the destination would be.
    const tunnels: string[] = [];
    const proxy = createServer();
    proxy.on("connect", (request, socket) => {
      tunnels.push(request.url ?? "");
      const upstream = net.connect(port, "127.0.0.1", () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    if (route !== "direct") {
      vi.stubEnv("https_proxy", `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
    }
    const resolve = async () => [{ address: "127.0.0.1", family: 4 }];
    const usual = createCheckedProxyDispatcher(resolve, () => {});
    const trusting = createCheckedProxyDispatcher(
      resolve,
      () => {},
      undefined,
      undefined,
      undefined,
      [ca!],
    );
    try {
      await expect(
        dispatcherFetch(`https://localhost:${port}/`, { dispatcher: usual } as RequestInit),
      ).rejects.toThrow();
      const response = await dispatcherFetch(`https://localhost:${port}/`, {
        dispatcher: trusting,
      } as RequestInit);
      expect(await response.text()).toBe("ok");
      expect(tunnels.length > 0).toBe(route !== "direct");
    } finally {
      await Promise.all([usual.close(), trusting.close()]);
      await new Promise((done) => server.close(done));
      await new Promise((done) => proxy.close(done));
    }
  },
);
