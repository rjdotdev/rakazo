import * as z from "zod";

const AirlineName = z.string().trim().min(1).max(60);
const AirportCode = z.string().regex(/^[A-Z]{3}$/);
/** The airport's own wall clock. */
const AirportTime = z.iso.datetime({ local: true });

export const FlightCabinSchema = z.enum(["economy", "premium_economy", "business", "first"]);
export type FlightCabin = z.infer<typeof FlightCabinSchema>;

const FlightSegmentSchema = z.strictObject({
  carrier: AirlineName,
  /** The airline code and flight number, such as BA182. */
  number: z.string().min(1).max(12).optional(),
  /** The airline that flies it, only when the source names another one. */
  operatedBy: AirlineName.optional(),
  from: AirportCode,
  to: AirportCode,
  departs: AirportTime,
  arrives: AirportTime,
  cabin: FlightCabinSchema.optional(),
});

export const FlightLegSchema = z.strictObject({
  minutes: z.number().int().positive().optional(),
  segments: z.array(FlightSegmentSchema).min(1).max(8),
});
export type FlightLeg = z.infer<typeof FlightLegSchema>;

export const FlightFareSchema = z.strictObject({
  /** The return flight this fare was priced with. */
  inbound: FlightLegSchema.optional(),
  /** The total for the whole party and trip. Missing when the source did not verify it. */
  price: z
    .strictObject({ amount: z.number().positive(), currency: z.string().regex(/^[A-Z]{3}$/) })
    .optional(),
  /** A missing count is unknown. */
  bags: z
    .strictObject({
      carryOn: z.number().int().nonnegative().optional(),
      checked: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type FlightFare = z.infer<typeof FlightFareSchema>;

export const MAX_FLIGHT_FARES = 10;

/** One outbound flight with what it can be bought as, cheapest first. */
export const FlightSchema = z.strictObject({
  outbound: FlightLegSchema,
  passengers: z.number().int().positive(),
  /** When the source read the fares. */
  checkedAt: z.iso.datetime().optional(),
  fares: z.array(FlightFareSchema).min(1).max(MAX_FLIGHT_FARES),
});
export type Flight = z.infer<typeof FlightSchema>;
