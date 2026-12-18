import { useEffect, useState } from "react";
import { parseDay } from "./calendar.js";
import { useWords } from "./labels.js";

const UNITS = ["day", "hour", "minute", "second"] as const;

/** The date-time as written, or the start of a bare "YYYY-MM-DD" day in the reader's own zone. */
function momentOf(value: unknown): number {
  const day = parseDay(value);
  if (day && typeof value === "string") {
    return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()).getTime();
  }
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

/** The time left in whole days, hours, minutes and seconds; nothing is left once it has passed. */
export function countdownParts(target: number, now: number) {
  const seconds = Math.max(0, Math.ceil((target - now) / 1000));
  return {
    days: Math.floor(seconds / 86_400),
    hours: Math.floor(seconds / 3600) % 24,
    minutes: Math.floor(seconds / 60) % 60,
    seconds: seconds % 60,
  };
}

/** The current time, moved on every second while `active`. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Counts down to a moment, then shows `done` (else zeros) in its place. */
export function Countdown({ to, label, done }: { to?: string; label?: string; done?: string }) {
  const words = useWords();
  const target = momentOf(to);
  const now = useNow(Number.isFinite(target));
  if (!Number.isFinite(target)) return null;
  const left = countdownParts(target, now);
  const over = target <= now;
  return (
    <div className="rk-countdown" role="timer" aria-label={label}>
      {over && typeof done === "string" && done ? (
        <div className="rk-countdown-done">{done}</div>
      ) : (
        <div className="rk-countdown-parts">
          {UNITS.map((unit, index) => {
            const value = Object.values(left)[index]!;
            const name = new Intl.NumberFormat(words.intl, {
              style: "unit",
              unit,
              unitDisplay: "long",
            })
              .formatToParts(value)
              .find((part) => part.type === "unit")?.value;
            return (
              <div className="rk-countdown-part" key={unit}>
                <b>{index === 0 ? words.number(value) : String(value).padStart(2, "0")}</b>
                <span>{name}</span>
              </div>
            );
          })}
        </div>
      )}
      {label ? <div className="rk-countdown-label">{label}</div> : null}
    </div>
  );
}

/** The time now in one place, ticking: a time zone name such as "Asia/Tokyo", else the reader's. */
export function Clock({
  zone,
  label,
  seconds,
}: {
  zone?: string;
  label?: string;
  seconds?: boolean;
}) {
  const words = useWords();
  const now = useNow(true);
  const options: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  };
  let time: string;
  try {
    time = words.date(now, { ...options, timeZone: typeof zone === "string" ? zone : undefined });
  } catch {
    time = words.date(now, options);
  }
  return (
    <div className="rk-clock" role="timer" aria-label={label}>
      <div className="rk-clock-time">{time}</div>
      {label ? <div className="rk-countdown-label">{label}</div> : null}
    </div>
  );
}
