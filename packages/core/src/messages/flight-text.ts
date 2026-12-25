import type { FlightFare, FlightLeg } from "@rakazo/contracts";

const localTime = (value: string) => value.slice(0, 16).replace("T", " ");

/** When a leg leaves and lands, on each airport's clock. */
export function flightTimesText({ segments }: FlightLeg): string {
  return `${localTime(segments[0]!.departs)} to ${localTime(segments.at(-1)!.arrives)}`;
}

/** Every flight of a leg on one line, for text-only readers. */
export function flightLegText({ segments }: FlightLeg): string {
  return segments
    .map((segment) =>
      [
        [segment.carrier, segment.number].filter(Boolean).join(" "),
        `${segment.from} ${localTime(segment.departs)} to ${segment.to} ${localTime(segment.arrives)}`,
        segment.cabin?.replaceAll("_", " "),
        segment.operatedBy && `operated by ${segment.operatedBy}`,
      ]
        .filter(Boolean)
        .join(", "),
    )
    .join("; ");
}

/** The total with its currency code, which reads the same in every country. */
export function flightPriceText(price: NonNullable<FlightFare["price"]>): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: price.currency,
    currencyDisplay: "code",
  })
    .format(price.amount)
    .replace(/\s/gu, " ");
}

export const flightCheckedText = (checkedAt: string) =>
  `${localTime(new Date(checkedAt).toISOString())} UTC`;
