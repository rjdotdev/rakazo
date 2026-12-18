/** Everything comment mode draws over the page, in the page's own accent; only the working skeleton bars are neutral grey. */
export const COMMENT_CSS = `
html[data-rk-comment],html[data-rk-comment] *{cursor:pointer!important}
.rk-pick,.rk-mark,.rk-flash{position:absolute;z-index:2147483646;pointer-events:none;box-sizing:border-box}
.rk-pick{border:2px solid var(--rk-accent);background:color-mix(in srgb,var(--rk-accent) 8%,transparent);opacity:0;transition:opacity .12s ease-out}
.rk-pick[data-show]{opacity:1}
.rk-mark{border:1px solid var(--rk-accent)}
.rk-mark[data-state=pinned],.rk-mark[data-state=working]{border-width:2px;background:color-mix(in srgb,var(--rk-accent) 8%,transparent)}
.rk-mark[data-state=working][data-text]{animation:rk-pulse 1.4s ease-in-out infinite}
.rk-badge[hidden]{display:none}
.rk-badge{position:absolute;top:-11px;right:-11px;display:flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:2px solid var(--background);border-radius:50%;background:var(--rk-accent);color:var(--background);font:600 11px/1 system-ui,sans-serif;box-shadow:0 1px 3px color-mix(in srgb,var(--foreground) 30%,transparent);animation:rk-pop .16s ease-out}
.rk-flash{border:2px solid var(--rk-accent);background:color-mix(in srgb,var(--rk-accent) 9%,transparent);animation:rk-flash 3s ease-out forwards}
[data-rk-working] img,[data-rk-working] canvas{opacity:.08!important}
svg[data-rk-bar] *{visibility:hidden!important}
[data-rk-bar]{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}
.rk-skel{position:absolute;z-index:2147483646;pointer-events:none;box-sizing:border-box;border-radius:999px;background:linear-gradient(100deg,color-mix(in srgb,var(--foreground) 9%,transparent) 30%,color-mix(in srgb,var(--foreground) 17%,transparent) 50%,color-mix(in srgb,var(--foreground) 9%,transparent) 70%) 0 0/300% 100%;animation:rk-shimmer 1.6s linear infinite}
@keyframes rk-shimmer{from{background-position:100% 0}to{background-position:0 0}}
@keyframes rk-flash{0%{opacity:0}8%{opacity:1}45%{opacity:1}100%{opacity:0}}
@keyframes rk-pulse{50%{background:color-mix(in srgb,var(--rk-accent) 16%,transparent)}}
@keyframes rk-pop{from{transform:scale(.6);opacity:0}}
@media (prefers-reduced-motion:reduce){.rk-flash{animation-duration:.01s}.rk-skel,.rk-mark,.rk-badge{animation:none}}`;
