import type { FlightCabin, FlightFare, FlightLeg } from "@rakazo/contracts";
import type { AdapterContext } from "../types.js";

/** Whole hours on the airport's clock, 0 to 23; the last hour is included. */
export type FlightHours = {
  earliest?: number;
  latest?: number;
  arrivalEarliest?: number;
  arrivalLatest?: number;
};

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
  excludedAirlines?: string[];
  departureHours?: FlightHours;
  returnHours?: FlightHours;
};

export type FlightItinerary = FlightFare & { outbound: FlightLeg };

export type FlightSearchResult =
  | { outcome: "found"; itineraries: FlightItinerary[]; checkedAt?: string }
  | {
      outcome: "refused";
      reason: "invalid_input" | "not_configured" | "limit_reached" | "unavailable";
      /** Safe to show the agent. */
      message?: string;
    };

/** Live fares. A price is given only when the source verified it and says when. */
export interface FlightSearchProvider {
  readonly id: string;
  search(request: FlightSearchRequest, context: AdapterContext): Promise<FlightSearchResult>;
}
