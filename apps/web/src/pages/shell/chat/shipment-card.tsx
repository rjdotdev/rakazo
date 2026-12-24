import { useLingui } from "@lingui/react/macro";
import { RemoteImagesContext, remoteImageRenders, useLinkPrompt } from "@rakazo/chat-ui/web";
import type { ProductItem, Shipment } from "@rakazo/contracts";
import { shipmentCard } from "@rakazo/core";
import { shipmentLabels } from "@rakazo/i18n/shipment";
import { buttonVariants } from "@rakazo/ui-web";
import type { LucideIcon } from "lucide-react";
import { CheckIcon, HouseIcon, PackageIcon, TruckIcon } from "lucide-react";
import { useContext, useRef } from "react";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { StoreMark } from "./products-block";

const STAGE_ICONS: Partial<Record<NonNullable<Shipment["stage"]>, LucideIcon>> = {
  ordered: PackageIcon,
  in_transit: TruckIcon,
  out_for_delivery: HouseIcon,
  delivered: CheckIcon,
};

/** One order's status, folded to its store and number once a later card shows it. */
export function ShipmentCard({
  items,
  shipment,
  updated,
  checkedAt,
}: {
  items: readonly ProductItem[];
  shipment: Shipment;
  updated: boolean;
  checkedAt: string;
}) {
  const { i18n, t } = useLingui();
  const container = useRef<HTMLDivElement>(null);
  const dialog = useLinkPrompt(container);
  const card = shipmentCard(items, shipment);
  const { store, titles, orderHref, trackingHref, progress } = card;
  // The bot writes the photo URL, which can carry chat text to its host, so photos follow the
  // reader's choice about web images.
  const loadRemote = useContext(RemoteImagesContext);
  const photos = card.photos.filter((src) => remoteImageRenders(src, loadRemote, false));
  const { orderNumber, carrier, stage } = shipment;
  const labels = shipmentLabels(shipment, i18n.locale);
  const StageIcon = stage && STAGE_ICONS[stage];
  const order = (
    <div className="flex min-w-0 items-center gap-3">
      {store && (
        <StoreMark
          item={{ title: store, store, href: orderHref, images: [] }}
          className="size-8 rounded-lg text-body-sm"
        />
      )}
      <div className="min-w-0 text-body">
        {store && (
          <div className="font-medium wrap-anywhere" dir="auto">
            {store}
          </div>
        )}
        {orderNumber && (
          <div className="wrap-anywhere text-muted-foreground">{t`Order ${orderNumber}`}</div>
        )}
      </div>
    </div>
  );
  if (updated)
    return (
      <div
        data-testid="shipment-card"
        className="flex w-full max-w-md items-center justify-between gap-4 rounded-2xl bg-card px-4 py-3 outline outline-border -outline-offset-1"
      >
        {order}
        <span className="shrink-0 text-body-sm text-muted-foreground">{t`Updated below`}</span>
      </div>
    );
  return (
    <div ref={container} className="w-full max-w-md">
      <div
        data-testid="shipment-card"
        className="flex flex-col gap-4 rounded-2xl bg-card p-4 outline outline-border -outline-offset-1"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span className="text-heading3 font-semibold">{labels.stage}</span>
          {labels.arrival && <span className="text-body">{labels.arrival}</span>}
        </div>
        {(carrier || progress !== undefined) && (
          <div className="flex items-center gap-2.5 text-body-sm text-muted-foreground">
            {carrier && (
              <>
                <StoreMark
                  item={{ title: carrier, store: carrier, href: trackingHref, images: [] }}
                  className="size-5 rounded-md text-caption"
                />
                <span className="max-w-1/2 truncate" dir="auto" title={carrier}>
                  {carrier}
                </span>
              </>
            )}
            {progress !== undefined && (
              <div aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/10">
                <div
                  className="h-full rounded-full bg-foreground"
                  style={{ width: `${progress * 100}%` }}
                />
              </div>
            )}
            {StageIcon && <StageIcon aria-hidden className="size-4 shrink-0 text-foreground" />}
          </div>
        )}
        {order}
        <div className="flex flex-col gap-2">
          {photos.length > 0 && (
            <div className="flex gap-2">
              {photos.map((src) => (
                <img
                  key={src}
                  src={src}
                  // The titles are below.
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  draggable={false}
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                  className="size-16 rounded-lg bg-favicon-plate object-contain p-1"
                />
              ))}
            </div>
          )}
          <span className="line-clamp-2 text-body wrap-anywhere" dir="auto" title={titles}>
            {titles}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {trackingHref && (
            <a
              href={trackingHref}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              {t`Track package`}
            </a>
          )}
          {orderHref && (
            <a
              href={orderHref}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              {t`View order`}
            </a>
          )}
          <span className="ms-auto text-label text-muted-foreground">
            {t`Checked ${formatRelativeTime(checkedAt)}`}
          </span>
        </div>
      </div>
      {dialog}
    </div>
  );
}
