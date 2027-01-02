import { once } from "node:events";
import { createServer, connect as netConnect } from "node:net";
import { expect, it } from "vitest";
import { defaultDialSocket, dialUpstreamProxyConnect } from "./upstream-proxy-connect.js";

async function startMockProxy(
  onConnect: (requestText: string, socket: import("node:net").Socket) => void,
) {
  const server = createServer((socket) => {
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      if (buf.includes("\r\n\r\n")) {
        socket.off("data", onData);
        onConnect(buf, socket);
      }
    };
    socket.on("data", onData);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

it("tunnels CONNECT with Basic auth and preserves trailing bytes after the response header", async () => {
  let receivedHeader = "";
  const mock = await startMockProxy((header, socket) => {
    receivedHeader = header;
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\nEARLY-BYTES");
    socket.on("data", (chunk) => {
      if (chunk.toString("utf8") === "PING") socket.write("PONG");
    });
  });
  try {
    const controller = new AbortController();
    const socket = await dialUpstreamProxyConnect({
      proxy: {
        url: `http://proxy.example.net:${mock.port}`,
        username: "alice_country-us",
        password: "secret:pass_session-123",
      },
      targetHost: "www.example.com",
      targetPort: 443,
      signal: controller.signal,
      resolveHostname: async () => [{ address: "198.51.100.10", family: 4 }],
      dialSocket: async ({ port }) => {
        const s = netConnect({ host: "127.0.0.1", port });
        await once(s, "connect");
        return s;
      },
    });
    try {
      const expectedAuth = Buffer.from("alice_country-us:secret:pass_session-123").toString(
        "base64",
      );
      expect(receivedHeader).toContain("CONNECT www.example.com:443 HTTP/1.1\r\n");
      expect(receivedHeader).toContain(`Proxy-Authorization: Basic ${expectedAuth}\r\n`);

      const firstChunk = await new Promise<string>((resolve) => {
        socket.once("data", (chunk: Buffer) => resolve(chunk.toString("utf8")));
      });
      expect(firstChunk).toBe("EARLY-BYTES");

      const reply = new Promise<string>((resolve) => {
        socket.once("data", (chunk: Buffer) => resolve(chunk.toString("utf8")));
      });
      socket.write("PING");
      expect(await reply).toBe("PONG");
    } finally {
      socket.destroy();
    }
  } finally {
    await mock.close();
  }
});

it("reaches the proxy on its next checked address after one lookup", async () => {
  const mock = await startMockProxy((_header, socket) => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  const resolved = [
    { address: "2606:4700::1", family: 6 },
    { address: "198.51.100.10", family: 4 },
  ];
  let lookups = 0;
  try {
    const socket = await dialUpstreamProxyConnect({
      proxy: { url: `http://proxy.example.net:${mock.port}` },
      targetHost: "www.example.com",
      signal: new AbortController().signal,
      resolveHostname: async () => {
        lookups += 1;
        return resolved;
      },
      dialSocket: (target) => {
        expect(target.addresses).toEqual(resolved);
        // Loopback stands in for the public addresses; nothing listens on the IPv6 one.
        return defaultDialSocket({
          ...target,
          addresses: [
            { address: "::1", family: 6 },
            { address: "127.0.0.1", family: 4 },
          ],
        });
      },
    });
    socket.destroy();
    expect(lookups).toBe(1);
  } finally {
    await mock.close();
  }
});

it("rejects non-200 CONNECT responses from the upstream proxy", async () => {
  const mock = await startMockProxy((_header, socket) => {
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
  });
  try {
    await expect(
      dialUpstreamProxyConnect({
        proxy: { url: `http://proxy.example.net:${mock.port}` },
        targetHost: "www.example.com",
        signal: new AbortController().signal,
        resolveHostname: async () => [{ address: "198.51.100.10", family: 4 }],
        dialSocket: async ({ port }) => {
          const s = netConnect({ host: "127.0.0.1", port });
          await once(s, "connect");
          return s;
        },
      }),
    ).rejects.toThrow(/refused CONNECT/i);
  } finally {
    await mock.close();
  }
});

it.each([
  { label: "loopback literal", url: "http://127.0.0.1:8080" },
  { label: "metadata literal", url: "http://169.254.169.254:80" },
  { label: "localhost name", url: "http://localhost:8080" },
  { label: "embedded credentials", url: "http://user:pass@proxy.example.net:8080" },
])("rejects disallowed proxy URL ($label)", async ({ url }) => {
  await expect(
    dialUpstreamProxyConnect({
      proxy: { url },
      targetHost: "www.example.com",
      signal: new AbortController().signal,
      resolveHostname: async () => [{ address: "198.51.100.10", family: 4 }],
    }),
  ).rejects.toThrow(/not allowed/i);
});

it("rejects proxy hostnames that resolve to any non-public IP address", async () => {
  await expect(
    dialUpstreamProxyConnect({
      proxy: { url: "http://rebind.example.net:8080" },
      targetHost: "www.example.com",
      signal: new AbortController().signal,
      resolveHostname: async () => [
        { address: "198.51.100.10", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    }),
  ).rejects.toThrow(/non-public/i);
});

it("rejects credentials containing CR or LF", async () => {
  await expect(
    dialUpstreamProxyConnect({
      proxy: { url: "http://proxy.example.net:8080", username: "bad\r\nuser" },
      targetHost: "www.example.com",
      signal: new AbortController().signal,
      resolveHostname: async () => [{ address: "198.51.100.10", family: 4 }],
    }),
  ).rejects.toThrow(/invalid characters/i);
});
