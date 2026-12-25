import type { AdapterContext, FlightSearchProvider } from "@rakazo/adapter-kit";
import type { ProductItem } from "@rakazo/contracts";
import { z } from "zod";
import { flightItem, groupFlights } from "./flight-options.js";
import {
  FLIGHT_SEARCH_LIMIT_REACHED,
  flightRefusalText,
  flightResultText,
} from "./flight-search.prompt.js";
import { flightSearchArgs } from "./flight-search.tool-definition.js";

/** Each search costs the deployment money. */
const MAX_FLIGHT_SEARCHES = 3;

/** Searches, posts the flights as cards and tells the bot what they are. */
export async function searchFlightsFromTool(
  provider: FlightSearchProvider,
  context: AdapterContext,
  args: unknown,
  /** The run's own count, kept between its calls. */
  run: { flightSearches?: number },
  /** Posts the cards and resolves to whether the run's reader sees them. */
  post: (items: ProductItem[]) => Promise<boolean>,
) {
  const parsed = flightSearchArgs.safeParse(args);
  if (!parsed.success) return { error: z.prettifyError(parsed.error) };
  const searches = run.flightSearches ?? 0;
  if (searches >= MAX_FLIGHT_SEARCHES) return { error: FLIGHT_SEARCH_LIMIT_REACHED };
  // Counted before the call: one that fails or never answers may still be charged.
  run.flightSearches = searches + 1;
  const request = parsed.data;
  const result = await provider.search(request, context);
  if (result.outcome === "refused") return { error: flightRefusalText(result) };
  const { adults, children = 0, infantsInSeat = 0, infantsOnLap = 0 } = request;
  const flights = groupFlights(result.itineraries, {
    passengers: adults + children + infantsInSeat + infantsOnLap,
    checkedAt: result.checkedAt,
  });
  const shown = flights.length > 0 && (await post(flights.map(flightItem)));
  return flightResultText(flights, shown);
}
