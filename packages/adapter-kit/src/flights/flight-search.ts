import type { FlightCabin, FlightFare, FlightLeg } from "@rakazo/contracts";
import type { AdapterContext } from "../types.js";

export type FlightSearchRequest = {
  origin: string;
  destination: string;
  departureDate: string;
  /** Makes it a round trip. */
  returnDate?: string;
  adults: number;
  children?: number;
  infantsInSeat?: number;
  infantsOnLap?: number;
  cabin?: FlightCabin;
  /** Two-letter country the trip is bought from; it sets the currency. */
  country?: string;
  maxStops?: number;
  airlines?: string[];
  /** Whole hours the outbound leaves in, 0 to 23; the last hour is included. */
  departureHours?: { earliest?: number; latest?: number };
};

export type FlightItinerary = FlightFare & { outbound: FlightLeg };

export type FlightSearchResult =
  | { outcome: "found"; itineraries: FlightItinerary[]; checkedAt?: string }
  /** The message is safe to show the agent. */
  | { outcome: "refused"; message: string };

/** Live fares. A price is given only when the source verified it and says when. */
export interface FlightSearchProvider {
  readonly id: string;
  search(request: FlightSearchRequest, context: AdapterContext): Promise<FlightSearchResult>;
}
