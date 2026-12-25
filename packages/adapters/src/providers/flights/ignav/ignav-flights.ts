import type {
  AdapterContext,
  FlightHours,
  FlightItinerary,
  FlightSearchProvider,
  FlightSearchRequest,
  FlightSearchResult,
} from "@rakazo/adapter-kit";
import { FlightCabinSchema, FlightFareSchema, FlightLegSchema } from "@rakazo/contracts";
import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import { readBoundedText } from "../../../integrations/connector-http.js";

const ANSWER_MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 30_000;

const legSchema = z
  .object({
    duration_minutes: z.number().optional(),
    segments: z.array(
      z.object({
        marketing_carrier_code: z.string().nullable(),
        marketing_carrier_name: z.string().nullable(),
        flight_number: z.string().nullable(),
        operating_carrier_code: z.string().nullable(),
        operating_carrier_name: z.string().nullable(),
        departure_airport: z.string(),
        departure_time_local: z.string(),
        arrival_airport: z.string(),
        arrival_time_local: z.string(),
        cabin_class: FlightCabinSchema.optional().catch(undefined),
      }),
    ),
  })
  .transform(
    (leg): z.input<typeof FlightLegSchema> => ({
      minutes: leg.duration_minutes || undefined,
      segments: leg.segments.map((segment) => {
        const code = segment.marketing_carrier_code;
        const operator = segment.operating_carrier_code;
        return {
          carrier: segment.marketing_carrier_name ?? code ?? "",
          number: segment.flight_number ? `${code ?? ""}${segment.flight_number}` : undefined,
          operatedBy:
            operator && operator !== code
              ? (segment.operating_carrier_name ?? operator)
              : undefined,
          from: segment.departure_airport,
          to: segment.arrival_airport,
          departs: segment.departure_time_local,
          arrives: segment.arrival_time_local,
          cabin: segment.cabin_class,
        };
      }),
    }),
  )
  .pipe(FlightLegSchema);

const itinerarySchema = z.object({
  outbound: legSchema,
  inbound: legSchema.optional(),
  price: z.object({ amount: z.number(), currency: z.string(), status: z.string() }),
  bags: z
    .object({ carry_on: z.number().optional(), checked: z.number().optional() })
    .transform(
      (bags): z.input<typeof FlightFareSchema.shape.bags> => ({
        carryOn: bags.carry_on,
        checked: bags.checked,
      }),
    )
    .pipe(FlightFareSchema.shape.bags)
    .optional(),
});

const answerSchema = z.object({
  itineraries: z.array(z.unknown()),
  observed_at: z.iso.datetime().nullable(),
});
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const hours = (range: FlightHours | undefined) =>
  range && {
    earliest_hour: range.earliest,
    latest_hour: range.latest,
    arrival_earliest_hour: range.arrivalEarliest,
    arrival_latest_hour: range.arrivalLatest,
  };

export class IgnavFlightSearchProvider implements FlightSearchProvider {
  readonly id = "ignav";
  constructor(private readonly options: { apiKey: string; fetch?: typeof fetch }) {}

  async search(request: FlightSearchRequest, context: AdapterContext): Promise<FlightSearchResult> {
    try {
      const response = await (this.options.fetch ?? fetch)(
        `https://ignav.com/api/fares/${request.returnDate ? "round-trip" : "one-way"}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Api-Key": this.options.apiKey },
          body: JSON.stringify({
            origin: request.origin,
            destination: request.destination,
            departure_date: request.departureDate,
            return_date: request.returnDate,
            adults: request.adults,
            children: request.children,
            infants_in_seat: request.infantsInSeat,
            infants_on_lap: request.infantsOnLap,
            cabin_class: request.cabin,
            market: request.country,
            max_stops: request.maxStops,
            airlines_include: request.airlines,
            airlines_exclude: request.excludedAirlines,
            departure_time_range: hours(request.departureHours),
            // The one-way search refuses this field.
            return_time_range: request.returnDate ? hours(request.returnHours) : undefined,
          }),
          signal: deadlineSignal(TIMEOUT_MS, context.signal),
          redirect: "error",
        },
      );
      const { text } = await readBoundedText(response, ANSWER_MAX_BYTES);
      if (!response.ok) return refusal(response.status, text);
      const answer = answerSchema.parse(JSON.parse(text));
      const itineraries = answer.itineraries.flatMap((raw): FlightItinerary[] => {
        const parsed = itinerarySchema.safeParse(raw);
        if (!parsed.success || (request.returnDate && !parsed.data.inbound)) return [];
        const { price, ...itinerary } = parsed.data;
        const verified =
          price.status === "verified" && answer.observed_at
            ? FlightFareSchema.shape.price.safeParse({
                amount: price.amount,
                currency: price.currency,
              }).data
            : undefined;
        return [{ ...itinerary, price: verified }];
      });
      if (answer.itineraries.length > 0 && itineraries.length === 0)
        throw new Error("no readable itinerary");
      return { outcome: "found", itineraries, checkedAt: answer.observed_at ?? undefined };
    } catch (error) {
      context.signal.throwIfAborted();
      getLogger().warn("flight_search.failed", {
        "error.type": error instanceof Error ? error.name : "unknown",
      });
      return { outcome: "refused", reason: "unavailable" };
    }
  }
}

function refusal(status: number, text: string): FlightSearchResult {
  let error: z.infer<typeof errorSchema>["error"] | undefined;
  try {
    error = errorSchema.safeParse(JSON.parse(text)).data?.error;
  } catch {
    // A proxy can answer with a page instead.
  }
  getLogger().warn("flight_search.refused", { "http.status": status, "error.code": error?.code });
  if (status === 400)
    return { outcome: "refused", reason: "invalid_input", message: error?.message.slice(0, 500) };
  if (status === 401) return { outcome: "refused", reason: "not_configured" };
  if (status === 402 || (status === 429 && error?.code === "monthly_spend_limit_reached"))
    return { outcome: "refused", reason: "limit_reached" };
  return { outcome: "refused", reason: "unavailable" };
}
