import { pageKitPalette } from "@rakazo/ui-tokens";

// Opening statement, gauge, timeline, countdown and clock: the blocks that give a page its face.
export const SIGNATURE_CSS = `
.rk-statement{display:flex;flex-direction:column;gap:.5rem;margin:.5rem 0 1rem;min-width:0}
.rk-statement-figure{font-size:clamp(3rem,13vw,5.5rem);line-height:1;font-weight:600;letter-spacing:-.035em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.rk-statement-text{margin:0;max-width:30ch;font-size:clamp(1.25rem,4vw,1.75rem);line-height:1.25;font-weight:500;letter-spacing:-.015em;color:var(--rk-secondary);text-wrap:balance}
.rk-statement[data-band] .rk-statement-text{max-width:36ch}
.rk-statement[data-lead] .rk-statement-text{max-width:24ch;font-size:clamp(1.75rem,6.5vw,3rem);line-height:1.1;font-weight:600;letter-spacing:-.025em;color:var(--foreground)}
.rk-statement-text strong{color:var(--foreground)}
.rk-statement[data-band]{--rk-band-ink:var(--foreground);width:100vw;margin-inline:calc(50% - 50vw);padding:clamp(1.75rem,6vw,3.5rem) max(var(--rk-pad-x),calc((100vw - var(--rk-page-max)) / 2 + var(--rk-pad-x)));background:color-mix(in srgb,var(--rk-band,var(--rk-accent)) 13%,var(--background));color:var(--rk-band-ink)}
.rk-statement[data-band=solid]{--rk-band-ink:var(--rk-on-band,var(--rk-on-c1));background:var(--rk-band,var(--rk-c1))}
.rk-statement[data-band] .rk-statement-figure{color:var(--rk-band,var(--rk-accent))}
.rk-statement[data-band=solid] :is(.rk-statement-figure,.rk-statement-text,.rk-statement-text strong){color:var(--rk-band-ink)}
.rk-statement[data-band]:not([data-band=solid]) .rk-statement-text{color:var(--foreground)}
.rk-statement[data-band][data-tone=success]{--rk-band:var(--rk-success)}
.rk-statement[data-band][data-tone=warning]{--rk-band:var(--rk-warning)}
.rk-statement[data-band][data-tone=danger]{--rk-band:var(--rk-danger)}
.rk-statement[data-band][data-tone=info]{--rk-band:var(--rk-accent)}
.rk-statement[data-band=solid][data-tone]{--rk-on-band:${pageKitPalette.shared.onColor}}
.rk-gauge{position:relative;display:inline-block;width:min(100%,9.5rem);aspect-ratio:1}
.rk-gauge-ring{display:block;width:100%;height:100%;fill:none;stroke-width:3.2}
.rk-gauge-track{stroke:var(--rk-track)}
.rk-gauge-arc{stroke:var(--rk-c1);stroke-linecap:round}
.rk-gauge-arc[class*="rk-tone-"]{stroke:currentColor}
.rk-gauge-text{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.125rem;text-align:center;padding:0 22%}
.rk-gauge-value{font-size:1.25rem;line-height:1.1;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.rk-gauge-label{font-size:.75rem;line-height:1rem;color:var(--rk-secondary)}
.rk-grid>.rk-gauge,.rk-grid>.rk-countdown,.rk-grid>.rk-clock{justify-self:center}
.rk-timeline{--rk-tl-name:clamp(5rem,32%,11rem);position:relative;display:grid;grid-template-columns:var(--rk-tl-name) minmax(0,1fr);padding-top:1.5rem;column-gap:.75rem;font-size:.875rem;line-height:1.25rem}
.rk-tl-plot{position:absolute;top:0;bottom:0;left:calc(var(--rk-tl-name) + .75rem + 8px);right:8px;pointer-events:none}
.rk-tl-tick{position:absolute;top:0;bottom:0;left:var(--rk-at);padding-inline-start:.25rem;border-inline-start:1px solid var(--rk-hairline);font-size:.6875rem;line-height:1rem;color:var(--rk-secondary);white-space:nowrap}
.rk-tl-today{position:absolute;top:1rem;bottom:0;left:var(--rk-today);width:2px;margin-inline-start:-1px;background:var(--rk-danger)}
.rk-tl-row{display:contents}
.rk-tl-name{display:flex;flex-direction:column;justify-content:center;padding:.5rem 0;min-width:0;overflow-wrap:anywhere}
.rk-tl-name small{font-size:.75rem;line-height:1rem;color:var(--rk-secondary)}
.rk-tl-track{position:relative;margin-inline:8px;min-height:2.5rem;border-top:1px solid var(--rk-hairline)}
.rk-tl-bar{position:absolute;top:50%;left:min(var(--rk-from),calc(100% - 6px));width:calc(var(--rk-to) - var(--rk-from));min-width:6px;height:.875rem;margin-top:-.4375rem;border-radius:4px;background:var(--rk-c1)}
.rk-tl-bar[class*="rk-tone-"]{background:currentColor}
.rk-tl-bar[data-milestone]{left:var(--rk-from);width:.875rem;min-width:0;border-radius:2px;transform:translateX(-50%) rotate(45deg)}
.rk-countdown,.rk-clock{display:flex;flex-direction:column;gap:.5rem}
.rk-countdown-parts{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem}
.rk-countdown-part{display:flex;flex-direction:column;min-width:3.25rem}
.rk-countdown-part b,.rk-clock-time{font-size:clamp(2rem,8vw,3rem);line-height:1;font-weight:600;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.rk-countdown-part span,.rk-countdown-label{font-size:.75rem;line-height:1rem;color:var(--rk-secondary)}
.rk-countdown-done{font-size:clamp(1.5rem,5vw,2.25rem);line-height:1.1;font-weight:600;letter-spacing:-.02em}
@media (max-width:720px){.rk-timeline{--rk-tl-name:max(4.5rem,32%)}.rk-gauge{width:min(100%,8rem)}}
@media print{.rk-gauge,.rk-timeline,.rk-statement{break-inside:avoid}.rk-statement[data-band]{width:auto;margin-inline:0;padding:1rem;background:none}}
`;
