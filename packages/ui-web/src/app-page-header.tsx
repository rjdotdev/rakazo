import type { ReactNode } from "react";
import { cn } from "./lib/utils.js";

/** Shared top bar for Labs workspace apps (Mail, Calendar, Board, CRM): fixed height, title scale, and trailing actions. */
export function AppPageHeader({
  title,
  leading,
  meta,
  actions,
  draggable = true,
  className,
}: {
  title: ReactNode;
  leading?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  draggable?: boolean;
  className?: string;
}) {
  return (
    <header
      className={cn(
        draggable ? "app-drag" : undefined,
        "flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 sm:gap-3 sm:px-4",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {leading}
        <h1 className="truncate text-heading3 font-semibold text-foreground">{title}</h1>
        {meta ? (
          <span className="ms-1.5 truncate text-body-sm text-muted-foreground">{meta}</span>
        ) : null}
      </div>
      {actions ? (
        <div className="app-no-drag flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
