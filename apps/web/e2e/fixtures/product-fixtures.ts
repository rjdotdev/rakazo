import type { Flight, MessageBlock, Shipment } from "@rakazo/contracts";

// Served by the dev server, so product cards show real photos without reaching the web.
// Cards load only https photos; the spec serves this host from the gallery's own files.
const productPhoto = (name: string) =>
  `https://images.example.test${new URL(`products/${name}.webp`, location.href).pathname}`;

// Unbroken words that are too long for any card, so narrow screens can be checked.
const longProduct = {
  title: "Stainlesssteelvacuuminsulatedwidemouthtravelbottlewithleakprooflid",
  price: "$1,299.99-$4,999.99-per-unit-before-tax",
  href: "https://outdoorsupply.example.test/bottle",
  store: "Thewidestoutdoorsupplystoreonthewholeinternet",
  badge: "Bestsellerininsulateddrinkware",
  rating: 4.2,
  reviews: 98765,
};

export const productCards: MessageBlock = {
  kind: "products",
  items: [
    {
      title: "Trail tumbler 30 oz with straw lid",
      price: "$24.00",
      images: ["tumbler-1", "tumbler-2", "tumbler-3"].map(productPhoto),
      href: "https://trailsupply.example.test/tumbler",
      store: "Trail Supply",
      badge: "Most reviewed",
      rating: 4.8,
      reviews: 284,
    },
    { ...longProduct, images: [productPhoto("bottle-1")] },
    {
      title: "Metro travel mug 16 oz",
      price: "$30.00",
      images: ["mug-1", "mug-2"].map(productPhoto),
      href: "https://metrogoods.example.test/mug",
      store: "Metro Goods",
      rating: 4.6,
      reviews: 1203,
    },
    {
      title: "Summit insulated flask 32 oz",
      price: "$36.00",
      images: ["flask-1", "flask-2", "flask-3"].map(productPhoto),
      href: "https://www.summitgear.example.test/flask",
      badge: "Top rated",
      rating: 4.9,
      reviews: 512,
    },
    {
      title: "Pocket thermos 12 oz",
      price: "$18.00",
      images: [productPhoto("thermos-1")],
      href: "https://campco.example.test/thermos",
      store: "Camp Co",
      orderHref: "https://campco.example.test/orders/1042",
    },
    {
      title: "Ceramic lined tumbler 20 oz",
      price: "$28.00",
      images: [productPhoto("bottle-1")],
      href: "https://trailsupply.example.test/ceramic",
      store: "Trail Supply",
      rating: 4.4,
      reviews: 61,
    },
    {
      title: "Insulated growler 64 oz",
      price: "$42.00",
      images: [productPhoto("missing")],
      href: "https://campco.example.test/growler",
      store: "Camp Co",
    },
  ],
};

const restockProductCards: MessageBlock = {
  kind: "products",
  items: [
    {
      title: "Trail tumbler",
      price: "$24.00",
      href: "https://trail.example.test/cup",
      images: [productPhoto("tumbler-1")],
      store: "Trail Supply",
      inStock: false,
      variant: "Sage / 30 oz",
    },
    {
      title: "Metro travel mug",
      price: "$30.00",
      href: "https://metrogoods.example.test/mug",
      images: [productPhoto("mug-1")],
      store: "Metro Goods",
      inStock: true,
    },
  ],
};

// The gallery's restock scenario: a sold-out card with a variant beside an in-stock one.
const restockChat = <M>(user: (text: string) => M, bot: (blocks: MessageBlock[]) => M) => [
  user("Can you find me a travel tumbler?"),
  bot([
    { kind: "text", text: "The sage tumbler is sold out. This travel mug is available." },
    restockProductCards,
  ]),
];

export const hotelCards: MessageBlock = {
  kind: "products",
  items: [
    {
      title: "Harbor House",
      badge: "4-star",
      rating: 4.3,
      reviews: 432,
      price: "$189/night",
      href: "https://stay.example.test/harbor",
    },
    {
      title: "Bay Lodge",
      rating: 4.7,
      reviews: 298,
      price: "$165/night",
      href: "https://stay.example.test/bay",
    },
    {
      title: "Old Town Courtyard Hotel and Gardens",
      rating: 4.5,
      reviews: 914,
      price: "$205/night",
      href: "https://stay.example.test/gardens",
    },
  ].map((item) => ({ ...item, isHotel: true, images: [], variant: "May 12–15 · 2 guests" })),
};

const shipmentCard = (
  order: { store: string; site: string; items: [title: string, photo: string][] },
  shipment: Shipment,
): MessageBlock => ({
  kind: "products",
  items: order.items.map(([title, photo]) => ({
    title,
    store: order.store,
    orderHref: `https://${order.site}/orders/1`,
    images: [productPhoto(photo)],
  })),
  shipment,
});
const hoursAgo = (hours: number) => ({
  createdAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
});

const trailOrder = {
  store: "Trail Supply",
  site: "trailsupply.example.test",
  items: [
    ["Trail tumbler 30 oz with straw lid", "tumbler-1"],
    ["Metro travel mug 16 oz", "mug-1"],
    ["Summit insulated flask 32 oz", "flask-1"],
  ] as [string, string][],
};
const trackingHref = "https://parcelpost.example.test/track/1";

// The gallery's shipment scenario: an order whose first card folds under its next check, one with
// nothing known yet, one out for delivery, one delivered and one cancelled.
type Bot<M> = (blocks: MessageBlock[], extra?: { createdAt: string }) => M;
const shipmentChat = <M>(user: (text: string) => M, bot: Bot<M>) => [
  user("I ordered a tumbler, a mug and a flask from Trail Supply, order TS-1042."),
  bot([shipmentCard(trailOrder, { orderNumber: "TS-1042", stage: "ordered" })], hoursAgo(26)),
  bot(
    [
      { kind: "text", text: "Your Trail Supply order has shipped with Parcel Post." },
      shipmentCard(trailOrder, {
        orderNumber: "TS-1042",
        stage: "in_transit",
        arrival: "2026-12-29",
        carrier: "Parcel Post",
        trackingHref,
      }),
    ],
    hoursAgo(6),
  ),
  bot(
    [
      shipmentCard(
        {
          store: "Summit Gear",
          site: "summitgear.example.test",
          items: [["Summit insulated flask 32 oz", "flask-2"]],
        },
        { orderNumber: "SG-88-20417" },
      ),
    ],
    hoursAgo(5),
  ),
  bot(
    [
      shipmentCard(
        {
          store: "Metro Goods",
          site: "metrogoods.example.test",
          items: [["Metro travel mug 16 oz", "mug-2"]],
        },
        {
          orderNumber: "M-5531",
          stage: "out_for_delivery",
          arrival: "2026-12-24",
          carrier: "City Couriers",
          trackingHref,
        },
      ),
    ],
    hoursAgo(3),
  ),
  bot(
    [
      shipmentCard(
        {
          store: "Camp Co",
          site: "campco.example.test",
          items: [["Pocket thermos 12 oz", "thermos-1"]],
        },
        {
          orderNumber: "1042",
          stage: "delivered",
          arrival: "2026-12-23",
          carrier: "Parcel Post",
          trackingHref,
        },
      ),
    ],
    hoursAgo(2),
  ),
  bot(
    [
      shipmentCard(
        {
          store: "Peak Outfitters",
          site: "peakoutfitters.example.test",
          items: [["Trail tumbler 30 oz with straw lid", "tumbler-2"]],
        },
        { orderNumber: "PO-7710", stage: "cancelled", arrival: "2026-12-30" },
      ),
    ],
    hoursAgo(1),
  ),
];

type FlightFixture = [
  carrier: string,
  number: string,
  route: string,
  departs: string,
  arrives: string,
];
const flightLeg = (minutes: number, ...flights: FlightFixture[]): Flight["outbound"] => ({
  minutes,
  segments: flights.map(([carrier, number, route, departs, arrives]) => ({
    carrier,
    number,
    from: route.slice(0, 3),
    to: route.slice(4),
    departs: `2027-02-${departs}:00`,
    arrives: `2027-02-${arrives}:00`,
    cabin: "economy",
  })),
});
const flightCards = (flights: Omit<Flight, "passengers" | "checkedAt">[]): MessageBlock => ({
  kind: "products",
  items: flights.map((flight) => ({
    title: flight.outbound.segments.map((segment) => segment.number).join(", "),
    images: [],
    flight: { ...flight, passengers: 2, checkedAt: hoursAgo(1).createdAt },
  })),
});
const overnight = flightLeg(410, ["Harbor Air", "HA182", "JFK-LHR", "09T23:20", "10T11:10"]);
const partner = flightLeg(420, ["Cloudline", "CL2503", "JFK-LHR", "09T21:25", "10T09:25"]);
Object.assign(partner.segments[0]!, { operatedBy: "Northwind Atlantic", cabin: "business" });
const connecting = flightLeg(
  1095,
  ["Fjord Airways", "FA916", "JFK-CPH", "09T17:45", "10T07:10"],
  ["Fjord Airways", "FA527", "CPH-LHR", "10T15:20", "10T17:00"],
);
connecting.segments[0]!.cabin = "premium_economy";

// The gallery's flights scenario: a round trip with returns to choose from, mixed cabins, another
// operating airline and a fare without a confirmed price, then a one-way flight.
const flightChat = <M>(user: (text: string) => M, bot: Bot<M>) => [
  user("Find us flights from New York to London, February 9 to 16."),
  bot([
    { kind: "text", text: "Harbor Air is the only nonstop with an evening departure." },
    flightCards([
      {
        outbound: overnight,
        fares: [
          {
            inbound: flightLeg(505, ["Harbor Air", "HA2220", "LHR-JFK", "16T07:25", "16T10:50"]),
            price: { amount: 791, currency: "USD" },
            bags: { carryOn: 1, checked: 0 },
          },
          {
            inbound: flightLeg(
              739,
              ["Emerald Air", "EA159", "LHR-DUB", "16T12:10", "16T13:35"],
              ["Emerald Air", "EA107", "DUB-JFK", "16T16:35", "16T19:29"],
            ),
            price: { amount: 827, currency: "USD" },
          },
        ],
      },
      {
        outbound: connecting,
        fares: [
          {
            inbound: flightLeg(520, ["Fjord Airways", "FA500", "LHR-JFK", "16T06:40", "16T10:20"]),
            price: { amount: 668, currency: "USD" },
          },
        ],
      },
      {
        outbound: partner,
        fares: [
          { inbound: flightLeg(520, ["Cloudline", "CL1681", "LHR-JFK", "16T08:55", "16T12:35"]) },
        ],
      },
    ]),
  ]),
  user("And only the way there?"),
  bot([
    flightCards([
      {
        outbound: overnight,
        fares: [{ price: { amount: 402, currency: "USD" }, bags: { carryOn: 1, checked: 2 } }],
      },
    ]),
  ]),
];

export const productChats = <M>(user: (text: string) => M, bot: Bot<M>) => [
  { id: "restock", label: "Restock", messages: restockChat(user, bot) },
  { id: "shipments", label: "Shipments", messages: shipmentChat(user, bot) },
  { id: "flights", label: "Flights", messages: flightChat(user, bot) },
];
