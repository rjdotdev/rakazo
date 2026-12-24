import { ph, plural, t } from "@lingui/core/macro";
import type { Flight, FlightCabin, FlightFare, FlightLeg } from "@rakazo/contracts";

/** An airport's wall clock carries no zone, so it is read and written as if it were UTC. */
const wallClock = (local: string) => new Date(`${local}Z`);

const dayLabel = (local: string, locale: string) =>
  wallClock(local).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

function timesLabel({ departs, arrives }: { departs: string; arrives: string }, locale: string) {
  const time = (local: string) =>
    wallClock(local).toLocaleTimeString(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });
  const landsLater = departs.slice(0, 10) !== arrives.slice(0, 10);
  const arrival = landsLater ? `${time(arrives)} (${dayLabel(arrives, locale)})` : time(arrives);
  return `${time(departs)} – ${arrival}`;
}

function cabinLabel(cabin: FlightCabin): string {
  switch (cabin) {
    case "economy":
      return t`Economy`;
    case "premium_economy":
      return t`Premium economy`;
    case "business":
      return t`Business`;
    case "first":
      return t`First`;
  }
}

/** One direction of a trip, as a whole and flight by flight. */
export function flightLegLabels({ segments, minutes }: FlightLeg, locale: string) {
  const first = segments[0]!;
  const last = segments.at(-1)!;
  const stops = segments.length - 1;
  const duration =
    minutes && t`${ph({ hours: Math.floor(minutes / 60) })}h ${ph({ minutes: minutes % 60 })}m`;
  return {
    airlines: [...new Set(segments.map((segment) => segment.carrier))].join(", "),
    route: `${first.from} – ${last.to}`,
    day: dayLabel(first.departs, locale),
    times: timesLabel({ departs: first.departs, arrives: last.arrives }, locale),
    stops: stops ? plural(stops, { one: "# stop", other: "# stops" }) : t`Nonstop`,
    duration,
    // More than one name says that the cabin changes on the way.
    cabins: [...new Set(segments.flatMap(({ cabin }) => (cabin ? cabinLabel(cabin) : [])))].join(
      ", ",
    ),
    flights: segments.map((segment) => ({
      name: [segment.carrier, segment.number].filter(Boolean).join(" "),
      route: `${segment.from} – ${segment.to}`,
      day: dayLabel(segment.departs, locale),
      times: timesLabel(segment, locale),
      cabin: segment.cabin && cabinLabel(segment.cabin),
      operatedBy: segment.operatedBy && t`Operated by ${ph({ airline: segment.operatedBy })}`,
    })),
  };
}

/** What a fare costs, for whom, and the bags its source named. */
export function flightFareLabels(
  { price, inbound, bags }: FlightFare,
  flight: Flight,
  locale: string,
) {
  const { passengers } = flight;
  return {
    price: price
      ? new Intl.NumberFormat(locale, { style: "currency", currency: price.currency }).format(
          price.amount,
        )
      : t`Price not confirmed`,
    covers: inbound
      ? plural(passengers, {
          one: "Round trip, # passenger",
          other: "Round trip, # passengers",
        })
      : plural(passengers, { one: "One way, # passenger", other: "One way, # passengers" }),
    bags: [
      bags?.carryOn === undefined
        ? undefined
        : plural(bags.carryOn, {
            0: "No carry-on bag",
            one: "# carry-on bag",
            other: "# carry-on bags",
          }),
      bags?.checked === undefined
        ? undefined
        : plural(bags.checked, {
            0: "No checked bag",
            one: "# checked bag",
            other: "# checked bags",
          }),
    ],
  };
}

/** When the source read the fares, with the day once that is not today. */
export function flightCheckedLabel(checkedAt: string, locale: string, now = new Date()): string {
  const checked = new Date(checkedAt);
  const today = checked.toDateString() === now.toDateString();
  const when = checked.toLocaleString(locale, {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
  return t`Checked ${ph({ when })}`;
}
