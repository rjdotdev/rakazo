import type { AdapterContext } from "@rakazo/adapter-kit";
import type { ProductItem } from "@rakazo/contracts";
import { ProductsBlock } from "@rakazo/contracts";
import { productTextLines } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IgnavFlightSearchProvider } from "../providers/flights/ignav/ignav-flights.js";
import {
  badAirport,
  badKey,
  mixedCabins,
  noResults,
  oneWay,
  party,
  roundTrip,
} from "../providers/flights/ignav/ignav-flights.test-support.js";
import { selectBuiltinToolsForRun } from "../runs/tools/run-tool-selection.js";
import { searchFlightsFromTool } from "./flight-search.js";
import { createFlightSearchProvider } from "./flight-search-factory.js";

const ONE_WAY = { origin: "SFO", destination: "JFK", departureDate: "2027-02-09" };
const ROUND_TRIP = {
  origin: "JFK",
  destination: "LHR",
  departureDate: "2027-02-09",
  returnDate: "2027-02-16",
};

const post = vi.fn<(items: ProductItem[]) => Promise<boolean>>();

function setup(...answers: { status?: number; body: unknown }[]) {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => {
    const { status = 200, body } = answers[Math.min(fetch.mock.calls.length, answers.length) - 1]!;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  const provider = new IgnavFlightSearchProvider({
    apiKey: "test-key",
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  const controller = new AbortController();
  const run = {};
  const context = { signal: controller.signal } as AdapterContext;
  const search = (args: Record<string, unknown>) =>
    searchFlightsFromTool(provider, context, args, run, post);
  return { search, fetch, controller };
}

/** The items of the card the search posted, as the app would read them back. */
function posted() {
  const items = post.mock.calls.at(-1)![0];
  return ProductsBlock.parse(JSON.parse(JSON.stringify({ kind: "products", items }))).items;
}
const sent = (fetch: ReturnType<typeof setup>["fetch"]) =>
  JSON.parse(String(fetch.mock.calls[0]![1]!.body));

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(true);
});

describe("flight_search", () => {
  it("shows each outbound once, with the total of each return priced with it", async () => {
    const { search, fetch } = setup({ body: roundTrip });
    const result = await search(ROUND_TRIP);
    expect(String(fetch.mock.calls[0]![0])).toMatch(/\/round-trip$/);
    const flights = posted().map((item) => item.flight!);
    expect(
      flights.map(({ outbound, fares }) => [
        outbound.segments[0]!.number,
        fares.map((fare) => [fare.inbound!.segments[0]!.number, fare.price?.amount]),
      ]),
    ).toEqual([
      [
        "BA182",
        [
          ["B62220", 791],
          ["EI159", 827],
        ],
      ],
      ["SK916", [["SK500", 668]]],
      ["KL2503", [["AF1681", 856]]],
    ]);
    expect(flights[2]!.outbound.segments[0]!.operatedBy).toBe("Virgin Atlantic");
    // An operator the source does not name is unknown, not the marketing airline or another one.
    expect(flights[2]!.fares[0]!.inbound!.segments.map((segment) => segment.operatedBy)).toEqual([
      undefined,
      "Delta Air Lines",
    ]);
    expect(result).toMatchObject({
      flights: [
        expect.stringContaining("USD 827.00 total"),
        expect.any(String),
        expect.any(String),
      ],
    });
  });

  it("keeps the source's total for the whole party and says so where only text is read", async () => {
    const { search, fetch } = setup({ body: party });
    await search({ ...ONE_WAY, adults: 2, children: 1, country: "us" });
    expect(sent(fetch)).toEqual({
      origin: "SFO",
      destination: "JFK",
      departure_date: "2027-02-09",
      adults: 2,
      children: 1,
      market: "US",
    });
    const [item] = posted();
    expect(item!.flight).toMatchObject({
      passengers: 3,
      fares: [{ price: { amount: 369, currency: "USD" } }],
    });
    expect(productTextLines({ kind: "products", items: posted() })).toEqual([
      "SFO to JFK, Delta Air Lines DL670 (2027-02-09 22:00 to 2027-02-10 06:23, nonstop, 3 passengers): USD 369.00 total, checked 2026-12-24 17:32 UTC",
    ]);
  });

  it("sends the hours and airlines asked for, and return hours only for a round trip", async () => {
    const wishes = {
      excludedAirlines: ["b6"],
      departureHours: { earliest: 6, latest: 11, arrivalEarliest: 14, arrivalLatest: 20 },
      returnHours: { earliest: 15, latest: 21, arrivalEarliest: 17, arrivalLatest: 23 },
    };
    const { search, fetch } = setup({ body: roundTrip });
    await search({ ...ROUND_TRIP, ...wishes });
    expect(sent(fetch)).toMatchObject({
      airlines_exclude: ["B6"],
      departure_time_range: {
        earliest_hour: 6,
        latest_hour: 11,
        arrival_earliest_hour: 14,
        arrival_latest_hour: 20,
      },
      return_time_range: {
        earliest_hour: 15,
        latest_hour: 21,
        arrival_earliest_hour: 17,
        arrival_latest_hour: 23,
      },
    });
    const single = setup({ body: oneWay });
    await single.search({ ...ONE_WAY, ...wishes });
    expect(sent(single.fetch)).not.toHaveProperty("return_time_range");
  });

  it("reads the cabin from each flight and the bags only when the source names them", async () => {
    const mixed = setup({ body: mixedCabins });
    await mixed.search({ origin: "DEL", destination: "BOM", departureDate: "2027-02-09" });
    const [emirates] = posted();
    expect(emirates!.flight!.outbound.segments.map((segment) => segment.cabin)).toEqual([
      "premium_economy",
      "economy",
    ]);
    const plain = setup({ body: oneWay });
    await plain.search(ONE_WAY);
    expect(posted().map((item) => item.flight!.fares[0]!.bags)).toEqual([
      { carryOn: 1, checked: 0 },
      undefined,
    ]);
  });

  it.each([
    ["unverified", { price: { amount: 123, currency: "USD", status: "unverified" } }, {}],
    ["zero", { price: { amount: 0, currency: "USD", status: "verified" } }, {}],
    ["undated", {}, { observed_at: null }],
  ])("shows a flight without its price when that is %s", async (_kind, itinerary, answer) => {
    const [first] = oneWay.itineraries;
    const { search } = setup({
      body: { ...oneWay, ...answer, itineraries: [{ ...first, ...itinerary }] },
    });
    const result = await search(ONE_WAY);
    const [item] = posted();
    expect(item!.price).toBeUndefined();
    expect(item!.flight!.fares).toEqual([{ bags: { carryOn: 1, checked: 0 } }]);
    expect(result).toMatchObject({ flights: [expect.stringContaining("price not verified")] });
  });

  it("runs three paid searches per run, counting the ones that failed", async () => {
    const { search, fetch } = setup({ status: 503, body: "down" }, { body: noResults });
    await search(ONE_WAY);
    await Promise.all([search(ONE_WAY), search(ONE_WAY), search(ONE_WAY)]);
    await expect(search(ONE_WAY)).resolves.toMatchObject({
      error: expect.stringContaining("last flight search"),
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [400, badAirport, "supported 3-letter airport"],
    [401, badKey, "not set up correctly"],
    [402, { error: { code: "payment_required", message: "Pay." } }, "allowance is used up"],
    [429, { error: { code: "monthly_spend_limit_reached", message: "Limit." } }, "used up"],
    [429, { error: { code: "rate_limited", message: "Slow down." } }, "could not be searched now"],
    [424, { error: { code: "upstream", message: "No." } }, "could not be searched now"],
    [503, "<html>", "could not be searched now"],
    [200, { itineraries: [{ changed: true }], observed_at: null }, "could not be searched now"],
  ])("tells the bot what to do after a %s answer, without a retry", async (status, body, text) => {
    const { search, fetch } = setup({ status, body });
    const result = await search(ONE_WAY);
    expect(result).toMatchObject({ error: expect.stringContaining(text) });
    expect(JSON.stringify(result)).not.toContain("test-key");
    expect(fetch).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
  });

  it("stops with the run instead of reporting a failed search", async () => {
    const { search, fetch, controller } = setup({ body: oneWay });
    fetch.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    await expect(search(ONE_WAY)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("gives the fares and their checked time as text where no card can be posted", async () => {
    post.mockResolvedValue(false);
    const { search } = setup({ body: oneWay });
    await expect(search(ONE_WAY)).resolves.toMatchObject({
      flights: [expect.stringContaining("USD 123.00"), expect.stringContaining("USD 122.39")],
      checked: "2026-12-24 17:32 UTC",
      note: expect.stringContaining("may not see cards"),
    });
  });
});

it("offers the search only where both settings are there", () => {
  expect(createFlightSearchProvider({})).toBeUndefined();
  expect(createFlightSearchProvider({ FLIGHTS_PROVIDER: "ignav" })).toBeUndefined();
  expect(createFlightSearchProvider({ FLIGHTS_API_KEY: "test-key" })).toBeUndefined();
  expect(
    createFlightSearchProvider({ FLIGHTS_PROVIDER: "ignav", FLIGHTS_API_KEY: "test-key" })?.id,
  ).toBe("ignav");
  const offered = (flightSearchEnabled: boolean) =>
    selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      groupId: null,
      trigger: "user",
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
      flightSearchEnabled,
    }).some((tool) => tool.name === "flight_search");
  expect([offered(false), offered(true)]).toEqual([false, true]);
});
