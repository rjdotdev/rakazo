import type { ConnectedApiRequest } from "@rakazo/adapter-kit";

export const CONNECTED_API_TIMEOUT_MS = 30_000;
export const CONNECTED_API_MAX_BYTES = 2 * 1024 * 1024;

/** The only hosts a request made with a connected account can reach, by app. */
const API_ORIGINS: Record<string, string> = {
  gmail: "https://gmail.googleapis.com",
  outlook: "https://graph.microsoft.com",
};

export function connectedApiUrl(app: string, { path }: ConnectedApiRequest): URL {
  const origin = API_ORIGINS[app];
  const url = origin ? new URL(path, origin) : undefined;
  // A path the URL parser rewrites (another host, dot segments, a query) is not the one asked for.
  if (!url || url.origin !== origin || url.pathname !== path) {
    throw new Error("Unsupported connected app request");
  }
  return url;
}
