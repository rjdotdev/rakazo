import type { FlightSearchResult } from "@rakazo/adapter-kit";
import type { Flight, FlightFare } from "@rakazo/contracts";
import { flightCheckedText, flightLegText, flightPriceText } from "@rakazo/core";

const RETURNS_LISTED = 3;

export const FLIGHT_SEARCH_LIMIT_REACHED =
  "That was the last flight search for this question. Answer from the fares you have, or ask the person what to change.";

const REFUSALS = {
  invalid_input: "The flight search refused these details.",
  not_configured:
    "Flight search is not set up correctly on this server. Tell the person its operator must check the key.",
  limit_reached: "This server's flight search allowance is used up. Tell the person.",
  unavailable: "Flights could not be searched now. Tell the person to try again later.",
};

export function flightRefusalText({
  reason,
  message,
}: Extract<FlightSearchResult, { outcome: "refused" }>): string {
  return message ? `${REFUSALS[reason]} ${message}` : REFUSALS[reason];
}

function fareText({ price, bags }: FlightFare): string {
  return [
    price ? `${flightPriceText(price)} total` : "price not verified",
    bags?.carryOn !== undefined && `carry-on bags ${bags.carryOn}`,
    bags?.checked !== undefined && `checked bags ${bags.checked}`,
  ]
    .filter(Boolean)
    .join(", ");
}

function flightText({ outbound, fares }: Flight): string {
  const leg = flightLegText(outbound);
  if (!fares[0]?.inbound) return `${leg}: ${fares.map(fareText).join(" / ")}`;
  const returns = fares
    .slice(0, RETURNS_LISTED)
    .map((fare) => `\n  return ${fare.inbound && flightLegText(fare.inbound)}: ${fareText(fare)}`);
  const more = fares.length - returns.length;
  return `${leg}${returns.join("")}${more > 0 ? `\n  ${more} more returns` : ""}`;
}

/** What the bot learns from a search: the fares on the cards and what the source cannot say. */
export function flightResultText(flights: readonly Flight[], shown: boolean) {
  const [first] = flights;
  if (!first) return { flights: [], note: "No flights found for these dates and wishes." };
  return {
    flights: flights.map(flightText),
    checked: first.checkedAt ? flightCheckedText(first.checkedAt) : "unknown",
    note: [
      shown
        ? "The person sees these as cards, so do not list them again."
        : "Your reader may not see cards. Write out the best fares, always with the checked time.",
      `Totals are for all ${first.passengers} passengers and the whole trip.`,
      first.fares[0]?.inbound &&
        "The returns are not a complete list; searching one airline finds more.",
      "The source gives no change or refund rules; a bag count not listed is unknown.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}
