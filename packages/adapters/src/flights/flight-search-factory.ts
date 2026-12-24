import type { FlightSearchProvider } from "@rakazo/adapter-kit";
import { IgnavFlightSearchProvider } from "../providers/flights/ignav/ignav-flights.js";

/** Off unless both settings are there, so a bot is never offered a search that cannot run. */
export function createFlightSearchProvider(
  env: NodeJS.ProcessEnv = process.env,
): FlightSearchProvider | undefined {
  const kind = env.FLIGHTS_PROVIDER?.trim().toLowerCase();
  const apiKey = env.FLIGHTS_API_KEY?.trim();
  if (!kind || kind === "disabled" || !apiKey) return undefined;
  if (kind !== "ignav") throw new Error("Unknown flight search provider");
  return new IgnavFlightSearchProvider({ apiKey });
}
