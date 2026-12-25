import type { ConnectorTool } from "@rakazo/adapter-kit";
import { FlightCabinSchema } from "@rakazo/contracts";
import { z } from "zod";

const place = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);
const airlines = z
  .array(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,3}$/),
  )
  .max(20);
const people = z.number().int().min(0).max(9);
const hour = z.number().int().min(0).max(23);
const hours = z.strictObject({
  earliest: hour.optional(),
  latest: hour.optional(),
  arrivalEarliest: hour.optional(),
  arrivalLatest: hour.optional(),
});

export const flightSearchArgs = z.strictObject({
  origin: place.describe("Airport or city code, such as JFK or LON."),
  destination: place,
  departureDate: z.iso.date(),
  returnDate: z.iso.date().optional().describe("Makes it a round trip."),
  adults: people.min(1).default(1),
  children: people.optional(),
  infantsInSeat: people.optional(),
  infantsOnLap: people.optional(),
  cabin: FlightCabinSchema.optional(),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional()
    .describe("Country the person buys in, such as GB. Sets the currency; US when omitted."),
  maxStops: z.number().int().min(0).max(2).optional().describe("Each way."),
  airlines: airlines.optional().describe("Only these airline codes."),
  excludedAirlines: airlines.optional(),
  departureHours: hours.optional().describe("Local hours of the outbound flight."),
  returnHours: hours.optional().describe("Local hours of the return flight."),
});

export const flightSearchTool: ConnectorTool = {
  name: "flight_search",
  description:
    "Search live flight fares and show them as cards the person can open and pick from. Work out dates from holiday names yourself. Pass only wishes they stated. If nothing comes back, search again without one wish and say which you dropped. Up to 3 searches per question. Only fares from this tool are real: never estimate one. It cannot book.",
  inputSchema: z.toJSONSchema(flightSearchArgs, { io: "input" }),
};
