import type { CSSProperties, ReactNode } from "react";
import { parseDay } from "./calendar.js";
import { toneClass } from "./data.js";
import { finite } from "./dataviz.js";
import { Inline } from "./inline.js";
import { objectItems } from "./items.js";
import { useWords } from "./labels.js";

const DAY_MS = 86_400_000;
const GAUGE_TONES = new Set(["success", "warning", "danger", "accent", "info"]);
const percent = (value: number) => `${Number(value.toFixed(3))}%`;

/**
 * The one big thing a page opens with: a sentence set large, with an optional figure above it
 * (a giant number, a date, a verdict word) that carries the tone.
 */
export function Statement({
  figure,
  tone,
  band,
  children,
}: {
  figure?: ReactNode;
  tone?: "success" | "warning" | "danger" | "accent" | "info";
  /** Sets the statement full width on a tinted or solid band, the way a page opens. */
  band?: "tint" | "solid";
  children?: ReactNode;
}) {
  const hasFigure = figure !== undefined && figure !== null && figure !== "";
  const hasText = children !== undefined && children !== null && children !== "";
  if (!hasFigure && !hasText) return null;
  return (
    <div
      className="rk-statement"
      data-lead={!hasFigure || undefined}
      data-band={band === "tint" || band === "solid" ? band : undefined}
      data-tone={tone}
    >
      {hasFigure ? (
        <div className={["rk-statement-figure", toneClass(tone)].filter(Boolean).join(" ")}>
          {figure}
        </div>
      ) : null}
      {hasText ? (
        <p className="rk-statement-text">
          <Inline>{children}</Inline>
        </p>
      ) : null}
    </div>
  );
}

/** One measure against its limit, as a ring with the figure in the middle. */
export function Gauge({
  value,
  max = 100,
  label,
  display,
  tone,
}: {
  value?: number;
  max?: number;
  label?: string;
  /** What the middle says; the share as a percentage by default. */
  display?: ReactNode;
  tone?: "success" | "warning" | "danger" | "accent" | "info";
}) {
  const words = useWords();
  const limit = finite(max) && max > 0 ? max : 100;
  const now = finite(value) ? Math.min(limit, Math.max(0, value)) : 0;
  const share = (now / limit) * 100;
  const shown = display !== undefined && display !== null && display !== "";
  const text = shown ? display : words.number(share / 100, { style: "percent" });
  return (
    // biome-ignore lint/a11y/useSemanticElements: a <meter> cannot hold the ring and its centred text.
    <div
      className="rk-gauge"
      role="meter"
      aria-label={typeof label === "string" ? label : undefined}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={now}
      aria-valuetext={
        typeof text === "string" || typeof text === "number" ? String(text) : undefined
      }
    >
      <svg className="rk-gauge-ring" viewBox="0 0 36 36" aria-hidden="true">
        <circle className="rk-gauge-track" cx="18" cy="18" r="15" pathLength="100" />
        <circle
          className={["rk-gauge-arc", GAUGE_TONES.has(String(tone)) && toneClass(tone)]
            .filter(Boolean)
            .join(" ")}
          cx="18"
          cy="18"
          r="15"
          pathLength="100"
          strokeDasharray={`${Number(share.toFixed(2))} ${Number((100 - share).toFixed(2))}`}
          transform="rotate(-90 18 18)"
        />
      </svg>
      <div className="rk-gauge-text">
        <b className="rk-gauge-value">{text}</b>
        {label ? <span className="rk-gauge-label">{label}</span> : null}
      </div>
    </div>
  );
}

type TimelineItem = {
  label?: string;
  /** "YYYY-MM-DD". */
  start?: string;
  /** "YYYY-MM-DD"; without it, or before the start, the item is a milestone. */
  end?: string;
  tone?: "success" | "warning" | "danger" | "accent" | "info";
  detail?: string;
};

/** Work laid out over dates: bars for spans, diamonds for milestones, a line for today. */
export function Timeline({ items, today }: { items?: TimelineItem[]; today?: string }) {
  const words = useWords();
  const placed = objectItems(items).flatMap((item) => {
    const start = parseDay(item.start);
    if (!start || typeof item.label !== "string") return [];
    const end = parseDay(item.end);
    return [{ item, start: start.getTime(), end: end && end >= start ? end.getTime() : undefined }];
  });
  if (placed.length === 0) return null;
  const low = Math.min(...placed.map((entry) => entry.start));
  const high = Math.max(...placed.map((entry) => entry.end ?? entry.start), low + DAY_MS);
  const at = (time: number) => ((time - low) / (high - low)) * 100;
  const day = (time: number) =>
    words.date(time, { month: "short", day: "numeric", timeZone: "UTC" });
  const first = new Date(low);
  const ticks = [low];
  // The first of each month inside the span, so a long plan keeps its bearings.
  for (
    let month = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
    month < high;
    month = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1)
  ) {
    ticks.push(month);
  }
  const now = parseDay(today)?.getTime();
  return (
    <div className="rk-timeline">
      <div className="rk-tl-plot" aria-hidden="true">
        {ticks.map((time) => (
          <span
            className="rk-tl-tick"
            key={time}
            style={{ "--rk-at": percent(at(time)) } as CSSProperties}
          >
            {time === low ? day(time) : words.date(time, { month: "short", timeZone: "UTC" })}
          </span>
        ))}
        {now !== undefined && now >= low && now <= high ? (
          <span
            className="rk-tl-today"
            style={{ "--rk-today": percent(at(now)) } as CSSProperties}
          />
        ) : null}
      </div>
      {placed.map(({ item, start, end }, index) => {
        const when = end === undefined ? day(start) : `${day(start)} – ${day(end)}`;
        const style = {
          "--rk-from": percent(at(start)),
          "--rk-to": percent(at(end ?? start)),
        } as CSSProperties;
        return (
          <div className="rk-tl-row" key={index}>
            <div className="rk-tl-name">
              <span>{item.label}</span>
              <small>{typeof item.detail === "string" && item.detail ? item.detail : when}</small>
            </div>
            <div className="rk-tl-track">
              <span
                className={["rk-tl-bar", toneClass(item.tone)].filter(Boolean).join(" ")}
                data-milestone={end === undefined || undefined}
                style={style}
                role="img"
                aria-label={`${item.label}, ${when}`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
