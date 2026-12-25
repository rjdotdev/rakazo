import type { FlightItinerary } from "@rakazo/adapter-kit";
import type { Flight, FlightFare, FlightLeg, ProductItem } from "@rakazo/contracts";
import { MAX_FLIGHT_FARES, MAX_PRODUCTS } from "@rakazo/contracts";
import { flightCheckedText, flightPriceText, flightTimesText } from "@rakazo/core";

const legKey = (leg: FlightLeg | undefined) =>
  JSON.stringify(leg?.segments.map(({ carrier, number, departs }) => [carrier, number, departs]));

const byPrice = (a: FlightFare, b: FlightFare) =>
  (a.price?.amount ?? Number.MAX_VALUE) - (b.price?.amount ?? Number.MAX_VALUE);

/** One entry per outbound flight in the source's order, each with the returns priced with it. */
export function groupFlights(
  itineraries: readonly FlightItinerary[],
  trip: Pick<Flight, "passengers" | "checkedAt">,
): Flight[] {
  const groups = new Map<string, { outbound: FlightLeg; fares: Map<string, FlightFare> }>();
  for (const { outbound, ...fare } of itineraries) {
    const key = legKey(outbound);
    const group = groups.get(key) ?? { outbound, fares: new Map<string, FlightFare>() };
    groups.set(key, group);
    const inbound = legKey(fare.inbound);
    const known = group.fares.get(inbound);
    if (!known || byPrice(fare, known) < 0) group.fares.set(inbound, fare);
  }
  return [...groups.values()].slice(0, MAX_PRODUCTS).map(({ outbound, fares }) => ({
    outbound,
    ...trip,
    fares: [...fares.values()].sort(byPrice).slice(0, MAX_FLIGHT_FARES),
  }));
}

/** The card, whose own text says all a reader without the flight view needs. */
export function flightItem(flight: Flight): ProductItem {
  const { segments } = flight.outbound;
  const [cheapest] = flight.fares;
  const stops = segments.length - 1;
  const airlines = [...new Set(segments.map((segment) => segment.carrier))].join(", ");
  const numbers = segments.flatMap((segment) => segment.number ?? []).join(", ");
  const checked = flight.checkedAt ? `, checked ${flightCheckedText(flight.checkedAt)}` : "";
  const total = cheapest?.price && `${flightPriceText(cheapest.price)} total${checked}`;
  return {
    title: `${segments[0]!.from} to ${segments.at(-1)!.to}, ${airlines} ${numbers}`.slice(0, 200),
    variant: [
      flightTimesText(flight.outbound),
      stops ? `${stops} stop${stops > 1 ? "s" : ""}` : "nonstop",
      cheapest?.inbound && "round trip",
      `${flight.passengers} passenger${flight.passengers > 1 ? "s" : ""}`,
    ]
      .filter(Boolean)
      .join(", "),
    price: total && (flight.fares.length > 1 ? `from ${total}` : total),
    images: [],
    flight,
  };
}
