import { lookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { connect as netConnect } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import {
  BrowserEgressHost,
  ipVersion,
  isNonPublicAddress,
  normalizeBrowserEgressProxyUrl,
} from "@rakazo/contracts";
import type { ResolvedAddress, ResolveHostname } from "../../network/network-address.js";

const MAX_RESPONSE_HEADER_BYTES = 8192;
/** As in proxy-dispatcher.ts, which is not imported because the desktop app bundles this file. */
const ADDRESS_ATTEMPT_TIMEOUT_MS = 2_000;

export interface UpstreamProxyConfig {
  url: string;
  username?: string;
  password?: string;
}

interface UpstreamProxyDialTarget {
  host: string;
  /** Already checked; the only addresses `host` may resolve to. */
  addresses: ResolvedAddress[];
  port: number;
  tls: boolean;
  servername?: string;
  signal: AbortSignal;
}

type UpstreamProxySocketDialer = (target: UpstreamProxyDialTarget) => Promise<Duplex>;

export interface DialUpstreamProxyOptions {
  proxy: UpstreamProxyConfig;
  targetHost: string;
  targetPort?: number;
  signal: AbortSignal;
  resolveHostname?: ResolveHostname;
  dialSocket?: UpstreamProxySocketDialer;
}

const defaultResolveHostname: ResolveHostname = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

export function defaultDialSocket(target: UpstreamProxyDialTarget): Promise<Duplex> {
  target.signal.throwIfAborted();
  return new Promise<Duplex>((resolve, reject) => {
    const options = {
      host: target.host,
      port: target.port,
      // Node tries the checked addresses in turn and never resolves the name itself.
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: ADDRESS_ATTEMPT_TIMEOUT_MS,
      lookup: ((_host, _options, callback) => callback(null, target.addresses)) as LookupFunction,
    };
    const socket = target.tls
      ? tlsConnect({ ...options, servername: target.servername, rejectUnauthorized: true })
      : netConnect(options);
    const onAbort = () => {
      cleanup();
      socket.destroy();
      reject(new Error("Upstream proxy connection aborted"));
    };
    const onError = (error: Error) => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const cleanup = () => {
      target.signal.removeEventListener("abort", onAbort);
      socket.off("error", onError);
      socket.off("connect", onConnect);
      socket.off("secureConnect", onConnect);
    };
    target.signal.addEventListener("abort", onAbort, { once: true });
    socket.once("error", onError);
    socket.once(target.tls ? "secureConnect" : "connect", onConnect);
  });
}

function readConnectResponse(socket: Duplex, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      socket.off("readable", onReadable);
      socket.off("error", onError);
      socket.off("end", onEnd);
      socket.off("close", onClose);
    };
    const fail = (message: string) => {
      cleanup();
      socket.destroy();
      reject(new Error(message));
    };
    const onAbort = () => fail("Upstream proxy handshake aborted");
    const onError = (error: Error) => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    const onEnd = () => fail("Upstream proxy closed before completing CONNECT");
    const onClose = () => fail("Upstream proxy closed before completing CONNECT");
    const onReadable = () => {
      for (;;) {
        const chunk = socket.read() as Buffer | string | null;
        if (chunk === null) return;
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        buffer = buffer.length ? Buffer.concat([buffer, bytes]) : bytes;
        const boundary = buffer.indexOf("\r\n\r\n");
        if (boundary === -1) {
          if (buffer.length > MAX_RESPONSE_HEADER_BYTES) {
            fail("Upstream proxy response header exceeded limit");
            return;
          }
          continue;
        }
        if (boundary > MAX_RESPONSE_HEADER_BYTES) {
          fail("Upstream proxy response header exceeded limit");
          return;
        }
        const headerText = buffer.subarray(0, boundary).toString("latin1");
        const statusLine = headerText.split("\r\n", 1)[0] ?? "";
        if (!/^HTTP\/1\.[01] 200(?:\s|$)/.test(statusLine)) {
          fail("Upstream proxy refused CONNECT tunnel");
          return;
        }
        const remainder = buffer.subarray(boundary + 4);
        cleanup();
        if (remainder.length > 0) socket.unshift(remainder);
        resolve();
        return;
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    socket.on("readable", onReadable);
    socket.once("error", onError);
    socket.once("end", onEnd);
    socket.once("close", onClose);
    onReadable();
  });
}

function proxyAuthorizationHeader(username?: string, password?: string): string | undefined {
  if (!username && !password) return undefined;
  const user = username ?? "";
  const pass = password ?? "";
  if (/[\r\n]/.test(user) || /[\r\n]/.test(pass)) {
    throw new Error("Upstream proxy credentials contain invalid characters");
  }
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

/**
 * Establishes an HTTP CONNECT tunnel through a validated public upstream HTTP/HTTPS proxy.
 * Credentials never leave the caller and resolved proxy addresses are pinned to public IPs.
 */
export async function dialUpstreamProxyConnect(options: DialUpstreamProxyOptions): Promise<Duplex> {
  const {
    proxy,
    targetHost,
    targetPort = 443,
    signal,
    resolveHostname = defaultResolveHostname,
    dialSocket = defaultDialSocket,
  } = options;
  signal.throwIfAborted();

  const normalizedUrl = normalizeBrowserEgressProxyUrl(proxy.url);
  if (!normalizedUrl) throw new Error("Upstream proxy URL is not allowed");
  const validTarget = BrowserEgressHost.safeParse(targetHost);
  if (!validTarget.success) throw new Error("Target host is not allowed");
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error("Target port is not allowed");
  }

  const parsed = new URL(normalizedUrl);
  const proxyHostname = parsed.hostname.toLowerCase();
  const proxyPort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  const tls = parsed.protocol === "https:";
  const literalIp = ipVersion(proxyHostname);

  const connectHost = proxyHostname.replace(/^\[|\]$/g, "");
  let addresses: ResolvedAddress[];
  if (literalIp !== 0) {
    if (isNonPublicAddress(proxyHostname)) {
      throw new Error("Upstream proxy resolved to a non-public address");
    }
    addresses = [{ address: connectHost, family: literalIp }];
  } else {
    addresses = await resolveHostname(proxyHostname);
    signal.throwIfAborted();
    if (!addresses.length) throw new Error("Upstream proxy hostname did not resolve");
    for (const entry of addresses) {
      if (isNonPublicAddress(entry.address)) {
        throw new Error("Upstream proxy resolved to a non-public address");
      }
    }
  }

  const auth = proxyAuthorizationHeader(proxy.username, proxy.password);
  const socket = await dialSocket({
    host: connectHost,
    addresses,
    port: proxyPort,
    tls,
    servername: tls && literalIp === 0 ? proxyHostname : undefined,
    signal,
  });

  try {
    const authority = `${validTarget.data}:${targetPort}`;
    const lines = [
      `CONNECT ${authority} HTTP/1.1`,
      `Host: ${authority}`,
      ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
      "Proxy-Connection: keep-alive",
      "",
      "",
    ];
    const response = readConnectResponse(socket, signal);
    socket.write(lines.join("\r\n"));
    await response;
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
