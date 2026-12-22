import type { PageMapPicture, PageMapView } from "@rakazo/contracts";
import {
  PAGE_MAP_MAX_LATITUDE,
  PAGE_MAP_MAX_SIDE,
  PAGE_MAP_MAX_ZOOM,
  PAGE_MAP_MIN_ZOOM,
} from "@rakazo/contracts";
import type { CSSProperties } from "react";
import { useContext, useEffect, useState } from "react";
import { Rows } from "./data.js";
import { useWidth } from "./dataviz/shared.js";
import { hostMessage } from "./host-messages.js";
import { objectItems } from "./items.js";
import { documentLanguage, PageLanguage, useWords } from "./labels.js";
import { Legend, SERIES } from "./text.js";
import { useTheme } from "./theme.js";

type LatLng = [number, number];
type Marker = {
  lat: number;
  lng: number;
  label?: string;
  number?: number;
  category?: string;
  detail?: string;
};
type MapProps = {
  center?: LatLng;
  zoom?: number;
  height?: number;
  markers?: Marker[];
  legend?: boolean;
  routes?: { points: LatLng[] }[];
};

// Unique to this document, so an answer meant for the page before a reload draws nothing here.
const DOCUMENT_KEY = Math.random().toString(36).slice(2, 10);
let requests = 0;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const valid = (lat: unknown, lng: unknown) =>
  typeof lat === "number" &&
  typeof lng === "number" &&
  Math.abs(lat) <= PAGE_MAP_MAX_LATITUDE &&
  Math.abs(lng) <= 180;
const isPoint = (point: unknown): point is LatLng =>
  Array.isArray(point) && valid(point[0], point[1]);

/** Web Mercator, with the whole world from 0 to 1. */
function project([lat, lng]: LatLng) {
  const sin = Math.sin((lat * Math.PI) / 180);
  return { x: (lng + 180) / 360, y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) };
}
/** The short way round, so places either side of the date line stay neighbours. */
const wrap = (dx: number) => dx - Math.round(dx);

/** The asked view, or the one that holds every point. */
function frame(points: LatLng[], width: number, height: number, center?: LatLng, zoom?: number) {
  let middle = center;
  const spots = points.map(project);
  const first = spots[0];
  if (!middle && first) {
    const xs = spots.map((spot) => first.x + wrap(spot.x - first.x));
    const ys = spots.map((spot) => spot.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
    middle = [lat, wrap(x - 0.5) * 360];
  }
  if (!middle) return undefined;
  const at = project(middle);
  const reach = (span: number, room: number) =>
    Math.log2(Math.max(room - 96, 48) / (2 * span * 256));
  const fit = Math.min(
    16,
    reach(Math.max(0, ...spots.map((spot) => Math.abs(wrap(spot.x - at.x)))), width),
    reach(Math.max(0, ...spots.map((spot) => Math.abs(spot.y - at.y))), height),
  );
  const level = Number.isFinite(zoom) ? Math.round(zoom!) : Math.floor(fit);
  return {
    lat: middle[0],
    lng: middle[1],
    zoom: clamp(level, PAGE_MAP_MIN_ZOOM, PAGE_MAP_MAX_ZOOM),
  };
}

/** The host's picture of a view. The last one stays up until the next arrives. */
function usePicture(view: PageMapView | undefined) {
  const [shown, setShown] = useState<PageMapPicture & { view: PageMapView }>();
  const key = view && JSON.stringify(view);
  useEffect(() => {
    if (!key) return;
    const asked = JSON.parse(key) as PageMapView;
    requests += 1;
    const id = `map-${DOCUMENT_KEY}-${requests}`;
    function answer(event: MessageEvent) {
      const data = hostMessage(event);
      if (data?.type !== "rakazo-page:map-answer" || data.id !== id) return;
      if (typeof data.image !== "string") return;
      setShown({ view: asked, image: data.image, attribution: String(data.attribution) });
    }
    window.addEventListener("message", answer);
    window.parent?.postMessage({ type: "rakazo-page:map", id, view: asked }, "*");
    return () => window.removeEventListener("message", answer);
  }, [key]);
  return shown;
}

/**
 * Places on a street map. The sandbox loads nothing, so the host sends one picture per view and
 * the pins are drawn over it. Without a picture the places are a list.
 */
function PlaceMap({ center, zoom, height = 360, markers, legend = true, routes }: MapProps) {
  const words = useWords();
  const lang = useContext(PageLanguage) ?? documentLanguage();
  const theme = useTheme().kind;
  const { ref, width } = useWidth(0);
  const [steps, setSteps] = useState(0);
  const [open, setOpen] = useState<number>();
  const places = objectItems(markers).filter((place) => valid(place.lat, place.lng));
  const lines = objectItems(routes).map((route) =>
    (Array.isArray(route.points) ? route.points : []).filter(isPoint),
  );
  const categories = [...new Set(places.flatMap((place) => place.category || []))];

  let view: PageMapView | undefined;
  if (width > 0) {
    // In steps, so dragging a window edge does not ask for a picture per pixel.
    const across = clamp(Math.ceil(width / 40) * 40, 200, PAGE_MAP_MAX_SIDE);
    const tall = Number.isFinite(height) ? clamp(height, 160, PAGE_MAP_MAX_SIDE) : 360;
    const down = clamp(Math.round((tall * across) / width), 50, PAGE_MAP_MAX_SIDE);
    const points = [...places.map((place): LatLng => [place.lat, place.lng]), ...lines.flat()];
    const framed = frame(points, across, down, isPoint(center) ? center : undefined, zoom);
    if (framed) {
      const level = clamp(framed.zoom + steps, PAGE_MAP_MIN_ZOOM, PAGE_MAP_MAX_ZOOM);
      view = { ...framed, zoom: level, width: across, height: down, theme, lang };
    }
  }
  const shown = usePicture(view);

  const named = places.map((place, index) => {
    const group = categories.indexOf(place.category ?? "");
    const tone = Math.max(0, group) % SERIES.length;
    return {
      ...place,
      number: Number.isFinite(place.number) ? place.number! : index + 1,
      name: String(place.label || `${place.lat}, ${place.lng}`),
      about: [place.category, place.detail].filter(Boolean),
      color: SERIES[tone],
      ink: `var(--rk-on-c${tone + 1})`,
    };
  });

  /** Where a coordinate falls on the picture, in percent. */
  function onPicture(point: LatLng, of: PageMapView) {
    const at = project(point);
    const middle = project([of.lat, of.lng]);
    const world = 256 * 2 ** of.zoom;
    return {
      x: 50 + (wrap(at.x - middle.x) * world * 100) / of.width,
      y: 50 + ((at.y - middle.y) * world * 100) / of.height,
    };
  }

  function zoomBy(step: number) {
    if (!view) return;
    const level = view.zoom + step;
    if (level < PAGE_MAP_MIN_ZOOM || level > PAGE_MAP_MAX_ZOOM) return;
    setSteps((current) => current + step);
    setOpen(undefined);
  }

  return (
    <div ref={ref} className="rk-map">
      {shown ? (
        <figure>
          <div
            className="rk-map-card"
            style={{ aspectRatio: `${shown.view.width} / ${shown.view.height}` }}
          >
            <img src={shown.image} alt="" />
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {lines.map((line, index) => (
                <polyline
                  key={index}
                  points={line
                    .map((point) => Object.values(onPicture(point, shown.view)).join(","))
                    .join(" ")}
                />
              ))}
            </svg>
            {named.map((place, index) => {
              const at = onPicture([place.lat, place.lng], shown.view);
              if (at.x < 0 || at.x > 100 || at.y < 0 || at.y > 100) return null;
              // Near a side, the label and popup lean inwards so the card does not cut them.
              const lean = at.x < 30 || at.x > 70 ? at.x : 50;
              return (
                <div
                  key={index}
                  className="rk-map-place"
                  data-open={open === index || undefined}
                  style={
                    { left: `${at.x}%`, top: `${at.y}%`, "--lean": `${lean}%` } as CSSProperties
                  }
                >
                  <button
                    type="button"
                    className="rk-map-pin"
                    style={{ background: place.color, color: place.ink }}
                    aria-label={[place.number, place.name, ...place.about].join(", ")}
                    aria-expanded={open === index}
                    onClick={(event) => {
                      // Safari does not focus a clicked button, and leaving it closes the popup.
                      event.currentTarget.focus();
                      setOpen(open === index ? undefined : index);
                    }}
                    onBlur={() => setOpen(undefined)}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape" || open !== index) return;
                      event.preventDefault();
                      setOpen(undefined);
                    }}
                  >
                    {place.number}
                  </button>
                  {open === index ? (
                    <div
                      className="rk-map-popup"
                      role="status"
                      dir="auto"
                      data-below={at.y < 22 || undefined}
                    >
                      <b>{place.name}</b>
                      {place.about.length ? (
                        <span>
                          {place.about.map((part, at) => (
                            <i key={at}>{part}</i>
                          ))}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {place.label ? (
                    <span className="rk-map-label" dir="auto" aria-hidden="true">
                      {place.label}
                    </span>
                  ) : null}
                </div>
              );
            })}
            <div className="rk-map-zoom">
              <button type="button" aria-label={words.t("zoomIn")} onClick={() => zoomBy(1)}>
                +
              </button>
              <button type="button" aria-label={words.t("zoomOut")} onClick={() => zoomBy(-1)}>
                −
              </button>
            </div>
          </div>
          <figcaption>{shown.attribution}</figcaption>
        </figure>
      ) : (
        <Rows
          rows={named.map((place) => ({
            lead: place.number,
            title: place.name,
            detail: place.detail,
            meta: place.category,
          }))}
        />
      )}
      {shown && legend !== false ? <Legend names={categories} dots /> : null}
    </div>
  );
}

const NativeMap = globalThis.Map;

/**
 * A page's code gets this in place of JavaScript's own `Map`, so `new Map()` has to keep
 * working there.
 */
export function PageMap(props: MapProps) {
  if (new.target) return new NativeMap(props as never) as never;
  return <PlaceMap {...props} />;
}
PageMap.prototype = NativeMap.prototype;
// Static methods such as `Map.groupBy` come along.
Object.setPrototypeOf(PageMap, NativeMap);

export { PageMap as Map };

export const MAP_CSS = `
.rk-map{display:flex;flex-direction:column;gap:.5rem;min-width:0}
.rk-map figure{margin:0;break-inside:avoid}
.rk-map .rk-legend-dot{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.rk-map figcaption{margin-top:.25rem;text-align:end;font-size:.75rem;line-height:1rem;color:var(--rk-tertiary)}
.rk-map-card{position:relative;overflow:hidden;border-radius:12px;background:var(--rk-fill);direction:ltr;isolation:isolate;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.rk-map-card>img,.rk-map-card>svg{position:absolute;inset:0;width:100%;height:100%}
.rk-map-card>svg{pointer-events:none;fill:none;stroke:var(--rk-c1);stroke-width:3;stroke-linejoin:round;stroke-linecap:round}
.rk-map-card>svg polyline{vector-effect:non-scaling-stroke}
.rk-map-place{position:absolute;width:0;height:0}
.rk-map-place[data-open]{z-index:1}
.rk-map-pin{position:absolute;translate:-50% -50%;display:flex;align-items:center;justify-content:center;min-width:28px;height:28px;padding:0 4px;border:2px solid var(--card);border-radius:999px;font:600 .8125rem/1 var(--rk-font);box-shadow:var(--rk-card-shadow);cursor:pointer}
.rk-map-label,.rk-map-popup,.rk-map-zoom{background:var(--card);color:var(--foreground);box-shadow:var(--rk-card-shadow)}
.rk-map-label,.rk-map-popup{position:absolute;translate:calc(-1 * var(--lean)) 0;width:max-content;max-width:14rem;border-radius:8px;font-size:.75rem;line-height:1rem;overflow-wrap:anywhere}
.rk-map-label{top:20px;padding:2px 8px;pointer-events:none}
.rk-map-popup{bottom:22px;z-index:1;display:flex;flex-direction:column;padding:8px 12px;text-align:start;font-size:.8125rem}
.rk-map-popup[data-below]{bottom:auto;top:20px}
.rk-map-popup span{display:flex;flex-wrap:wrap;column-gap:.5rem;color:var(--rk-secondary);font-style:normal}
.rk-map-popup i{font-style:inherit}
.rk-map-place[data-open] .rk-map-label{display:none}
.rk-map-place[data-open] .rk-map-pin{border-color:var(--foreground)}
.rk-map-label::before,.rk-map-popup::before{content:"";position:absolute;left:calc(var(--lean) - 4px);border:4px solid transparent}
.rk-map-label::before,.rk-map-popup[data-below]::before{bottom:100%;border-bottom-color:var(--card)}
.rk-map-popup:not([data-below])::before{top:100%;border-top-color:var(--card)}
.rk-map-zoom{position:absolute;top:8px;right:8px;z-index:2;display:flex;flex-direction:column;border-radius:10px;overflow:hidden}
[dir="rtl"] .rk-map-zoom{right:auto;left:8px}
.rk-map-zoom button{width:32px;height:32px;border:0;background:none;color:inherit;font:500 1.125rem/1 var(--rk-font);cursor:pointer}
.rk-map-zoom button+button{border-top:1px solid var(--rk-hairline)}
.rk-map button:focus-visible{outline:2px solid var(--rk-accent);outline-offset:2px}
@media print{.rk-map-zoom{display:none}}
`;
