import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Flight, FlightFare, FlightLeg } from "@rakazo/contracts";
import { flightCheckedLabel, flightFareLabels, flightLegLabels } from "@rakazo/i18n/flight";
import { Button, Dialog, DialogContent, DialogTitle, SectionHeading } from "@rakazo/ui-web";
import { cn } from "@rakazo/ui-web/lib/utils";
import type { MouseEvent } from "react";
import { useState } from "react";

/** One outbound flight. Its details hold the flights, and for a round trip its returns. */
export function FlightCard({
  flight,
  onPick,
}: {
  flight: Flight;
  /** Drafts the picked trip; absent where the reader cannot write in the chat. */
  onPick?: (fare: FlightFare) => void;
}) {
  const { i18n, t } = useLingui();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(false);
  const leg = flightLegLabels(flight.outbound, i18n.locale);
  const roundTrip = Boolean(flight.fares[0]?.inbound);
  const pick = (event: MouseEvent, fare: FlightFare) => {
    // A double click's second half can land on a button that just moved under the pointer.
    if (event.detail > 1) return;
    setOpen(false);
    onPick?.(fare);
  };
  return (
    <li className="flex w-68 max-w-[85%] shrink-0 snap-start overflow-hidden rounded-2xl bg-card outline outline-border -outline-offset-1">
      <button
        type="button"
        aria-haspopup="dialog"
        data-testid="flight-card"
        onClick={() => {
          setSelected(false);
          setOpen(true);
        }}
        className="flex min-w-0 flex-1 flex-col gap-1 p-4 text-start text-body text-muted-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span className="text-heading3 font-semibold wrap-anywhere text-foreground" dir="auto">
          {leg.airlines}
        </span>
        <span className="text-foreground">{leg.times}</span>
        <Facts of={[leg.route, leg.day]} />
        <Facts of={[leg.stops, leg.duration, leg.cabins]} />
        <FareLines flight={flight} fare={flight.fares[0]!} from className="mt-auto pt-3" />
        {flight.checkedAt && (
          <span className="text-label">{flightCheckedLabel(flight.checkedAt, i18n.locale)}</span>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
          <DialogTitle>{leg.route}</DialogTitle>
          <LegDetails leg={flight.outbound} />
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-col">
              <FareLines flight={flight} fare={flight.fares[0]!} from bags={!roundTrip} />
              {flight.checkedAt && (
                <span className="text-label text-muted-foreground">
                  {flightCheckedLabel(flight.checkedAt, i18n.locale)}
                </span>
              )}
            </div>
            {onPick && !selected && (
              <Button
                type="button"
                onClick={(event) => (roundTrip ? setSelected(true) : pick(event, flight.fares[0]!))}
              >
                {t`Select flight`}
              </Button>
            )}
          </div>
          {roundTrip && (selected || !onPick) && (
            <section className="flex flex-col gap-3">
              <SectionHeading variant="title">{t`Return flights`}</SectionHeading>
              <ul className="flex flex-col gap-3">
                {flight.fares.map((fare, index) => (
                  <li key={index} className="flex flex-col gap-3 rounded-xl bg-card p-4">
                    <LegDetails leg={fare.inbound!} />
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div className="flex flex-col">
                        <FareLines flight={flight} fare={fare} bags />
                      </div>
                      {onPick && (
                        <Button
                          type="button"
                          variant="secondary"
                          aria-label={t`Select return ${ph({ times: flightLegLabels(fare.inbound!, i18n.locale).times })}`}
                          onClick={(event) => pick(event, fare)}
                        >
                          {t`Select return`}
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </DialogContent>
      </Dialog>
    </li>
  );
}

function FareLines({
  flight,
  fare,
  from = false,
  bags = false,
  className,
}: {
  flight: Flight;
  fare: FlightFare;
  /** The cheapest of several returns, not the only total. */
  from?: boolean;
  bags?: boolean;
  className?: string;
}) {
  const { i18n, t } = useLingui();
  const labels = flightFareLabels(fare, flight, i18n.locale);
  const { price } = labels;
  return (
    <>
      <span className={cn("text-heading3 font-semibold text-foreground", className)}>
        {from && fare.price && flight.fares.length > 1 ? t`From ${price}` : price}
      </span>
      <span className="text-body-sm text-muted-foreground">{labels.covers}</span>
      {bags && <Facts of={labels.bags} className="text-body-sm text-muted-foreground" />}
    </>
  );
}

/** Known facts side by side, leaving out the ones the source did not name. */
function Facts({
  of,
  className,
}: {
  of: readonly (string | number | undefined)[];
  className?: string;
}) {
  return (
    <span className={cn("flex flex-wrap gap-x-3", className)}>
      {of.map((fact) => fact && <span key={fact}>{fact}</span>)}
    </span>
  );
}

function LegDetails({ leg }: { leg: FlightLeg }) {
  const { i18n } = useLingui();
  const labels = flightLegLabels(leg, i18n.locale);
  return (
    <div className="flex flex-col gap-3">
      <Facts of={[labels.stops, labels.duration]} className="text-body-sm text-muted-foreground" />
      {labels.flights.map((flight, index) => (
        <div key={index} className="flex flex-col text-body">
          <span className="font-medium wrap-anywhere" dir="auto">
            {flight.name}
          </span>
          <Facts of={[flight.day, flight.times]} />
          <Facts of={[flight.route, flight.cabin]} className="text-muted-foreground" />
          {flight.operatedBy && (
            <span className="wrap-anywhere text-muted-foreground" dir="auto">
              {flight.operatedBy}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
