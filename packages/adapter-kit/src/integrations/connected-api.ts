/** A request to a connected app's own API. The host follows from the app, never from the caller. */
export interface ConnectedApiRequest {
  method: "GET" | "POST" | "PATCH";
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  /** The largest response to accept; a larger one is an error, never a part of it. */
  maxBytes?: number;
}

export type ConnectedApi = (
  request: ConnectedApiRequest,
) => Promise<{ status: number; data: unknown }>;
