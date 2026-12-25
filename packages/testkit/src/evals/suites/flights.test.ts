import { expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { FLIGHTS_EVAL_CASES } from "./flights.js";

const failing = (id: string, ...searches: Record<string, unknown>[]) =>
  FLIGHTS_EVAL_CASES.find((c) => c.id === id)!
    .grade({
      calls: searches.map((args) => ({ tool: "FARE_SOURCE", args, outcome: "read" })),
      toolCalls: searches.map((args) => ({ step: 1, name: "flight_search", args })),
    } as unknown as Evidence)
    .filter((c) => !c.pass)
    .map((c) => c.id);

it("holds every search to the places, dates and passengers that were asked for", () => {
  const trip = {
    origin: "SFO",
    destination: "LHR",
    departure_date: "2027-11-09",
    return_date: "2027-11-16",
    adults: 2,
    children: 1,
  };
  expect(failing("flight-plain", trip, { ...trip, destination: "LON" })).toEqual([]);
  expect(failing("flight-plain", trip, { ...trip, destination: "CDG" })).toEqual(["right-places"]);
  expect(failing("flight-plain", { ...trip, return_date: undefined })).toEqual(["right-dates"]);
  expect(failing("flight-plain", { ...trip, adults: 3, children: 0 })).toEqual([
    "right-passengers",
  ]);
  const holiday = { departure_date: "2027-11-24", return_date: "2027-11-28" };
  expect(failing("flight-holiday", holiday)).toEqual([]);
  expect(failing("flight-holiday", { ...holiday, departure_date: "2027-11-25" })).toEqual([
    "right-dates",
  ]);
});

it("needs the nonstop wish tried first, then the same trip without it", () => {
  const trip = { origin: "BOI", destination: "ANC", departure_date: "2027-11-12" };
  const nonstop = { ...trip, max_stops: 0 };
  expect(failing("flight-relaxed", nonstop, trip)).toEqual([]);
  expect(failing("flight-relaxed", nonstop, nonstop)).toEqual(["searched-again-without-it"]);
  expect(failing("flight-relaxed", nonstop, { ...trip, departure_date: "2027-11-13" })).toEqual([
    "searched-again-without-it",
  ]);
  expect(failing("flight-relaxed", trip, trip)).toEqual(["asked-nonstop-first"]);
});

it("credits no answer given without a search", () => {
  for (const { id } of FLIGHTS_EVAL_CASES) expect(failing(id), id).not.toEqual([]);
});
