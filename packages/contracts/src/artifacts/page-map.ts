import { z } from "zod";

/** Web Mercator stops here, short of the poles. */
export const PAGE_MAP_MAX_LATITUDE = 85;
export const PAGE_MAP_MIN_ZOOM = 3;
export const PAGE_MAP_MAX_ZOOM = 20;
/** The largest side of one map picture, in CSS pixels. */
export const PAGE_MAP_MAX_SIDE = 640;

const Side = z.coerce.number().int().min(50).max(PAGE_MAP_MAX_SIDE);

/** The one map picture a page asks for. Numbers are coerced so a query string reads the same. */
export const PageMapViewSchema = z.object({
  lat: z.coerce.number().min(-PAGE_MAP_MAX_LATITUDE).max(PAGE_MAP_MAX_LATITUDE),
  lng: z.coerce.number().min(-180).max(180),
  zoom: z.coerce.number().int().min(PAGE_MAP_MIN_ZOOM).max(PAGE_MAP_MAX_ZOOM),
  width: Side,
  height: Side,
  theme: z.enum(["light", "dark"]),
  lang: z.string().max(35).optional(),
});
export type PageMapView = z.infer<typeof PageMapViewSchema>;

/** A map picture as a `data:` URL, with the credit shown beside it. */
export const PageMapPictureSchema = z.object({ image: z.string(), attribution: z.string() });
export type PageMapPicture = z.infer<typeof PageMapPictureSchema>;
