import { pageKitPalette } from "@rakazo/ui-tokens";

const drop = (color: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><path d='M3 21v-9a9 9 0 1 1 9 9z' fill='${color}' stroke='white' stroke-width='2'/></svg>`)}") 3 21,pointer`;

const FILL = "color-mix(in srgb,var(--rk-accent) 12%,transparent)";

/** What comment mode draws over a page, in the page kit's own accent. */
export const COMMENT_CSS = `
html[data-rk-comment],html[data-rk-comment] *{cursor:${drop(pageKitPalette.light.c1)}!important}
html[data-rk-comment] .rk-selection-comment{cursor:pointer!important}
.rk-pick,.rk-commented,.rk-changed{position:absolute;z-index:100;pointer-events:none;box-sizing:border-box}
.rk-pick,.rk-commented{border:1.5px solid var(--rk-accent);background:${FILL}}
.rk-pick{opacity:0;transition:opacity .12s ease-out}
.rk-pick[data-show]{opacity:1}
.rk-changed{overflow:visible;animation:rk-changed-out .4s ease-out 2.1s forwards}
.rk-changed rect{width:100%;height:100%;fill:none;stroke:var(--rk-accent);stroke-width:2;stroke-dasharray:1;animation:rk-changed-in .9s ease-out both}
html[data-rk-still] .rk-draw{animation:none;stroke-dasharray:none;stroke-dashoffset:0}
@keyframes rk-changed-in{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes rk-changed-out{to{opacity:0}}
@media (prefers-reduced-motion:reduce){.rk-pick{transition:none}.rk-changed rect{animation:none}}
@media print{.rk-pick,.rk-commented,.rk-changed{display:none}}
`;
