import { ph, t } from "@lingui/core/macro";
import type { Shipment } from "@rakazo/contracts";
import { localDateOfDay } from "@rakazo/core";

function stageLabel(stage: Shipment["stage"]): string {
  switch (stage) {
    case "ordered":
      return t`Ordered`;
    case "in_transit":
      return t`In transit`;
    case "out_for_delivery":
      return t`Out for delivery`;
    case "delivered":
      return t`Delivered`;
    case "cancelled":
      return t`Cancelled`;
    case undefined:
      return t`Status unknown`;
  }
}

/** A shipment card's title bar: the stage, and the day it is expected or was delivered. */
export function shipmentLabels({ stage, arrival }: Shipment, locale: string) {
  const day =
    arrival && stage !== "cancelled"
      ? localDateOfDay(arrival).toLocaleDateString(locale, {
          weekday: "short",
          month: "short",
          day: "numeric",
        })
      : undefined;
  return {
    stage: stageLabel(stage),
    arrival: day && stage !== "delivered" ? t`Expected ${ph({ date: day })}` : day,
  };
}
