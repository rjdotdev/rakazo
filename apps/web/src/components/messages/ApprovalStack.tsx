import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@rakazo/contracts";
import type { ApprovalStackGroup, ApprovalStackMessage, ApprovalStackView } from "@rakazo/core";
import { BotAvatar, Button, cn, resolvePersonaColorDef } from "@rakazo/ui-web";
import { ChevronLeft, ChevronRight, Layers } from "lucide-react";
import { useLayoutEffect } from "react";

export function ApprovalStackHeader<T extends ApprovalStackMessage>({
  group,
  view,
  speaker,
  revealMessageId,
  onReveal,
  onSelect,
  onToggleExpanded,
}: {
  group: ApprovalStackGroup<T>;
  view: ApprovalStackView;
  speaker?: { name: string; botId?: string; color: string; avatarSet?: BotAvatarSet };
  revealMessageId?: string;
  onReveal?: () => void;
  onSelect: (messageId: string) => void;
  onToggleExpanded: () => void;
}) {
  const { t } = useLingui();
  const count = group.messages.length;
  const { expanded, activeIndex, activeMessageId } = view;
  const revealIndex =
    revealMessageId != null ? group.messages.findIndex((m) => m.id === revealMessageId) : -1;
  const needsReveal = revealIndex !== -1 && !expanded && revealMessageId !== activeMessageId;

  useLayoutEffect(() => {
    if (needsReveal && revealMessageId != null) onSelect(revealMessageId);
    else if (revealIndex !== -1 && (expanded || revealMessageId === activeMessageId)) onReveal?.();
  }, [needsReveal, revealIndex, revealMessageId, expanded, activeMessageId, onSelect, onReveal]);

  const statusText = expanded
    ? plural(count, { one: "# approval", other: "# approvals" })
    : t`${activeIndex + 1} of ${count}`;
  const steps = [
    { label: t`Previous approval`, target: group.messages[activeIndex - 1], Icon: ChevronLeft },
    { label: t`Next approval`, target: group.messages[activeIndex + 1], Icon: ChevronRight },
  ];

  return (
    <div className="flex justify-start">
      <div className="w-full min-w-0 max-w-[min(calc(100%_-_8rem),36rem)] [@media(hover:none)]:max-w-xl">
        {speaker ? (
          <div
            className="mb-1.5 flex items-center gap-2 text-body-sm font-semibold tracking-tight"
            dir="auto"
            style={{ color: resolvePersonaColorDef(speaker.botId ?? "bot", speaker.color).hex }}
          >
            <BotAvatar
              color={speaker.color}
              avatarSet={speaker.avatarSet}
              identity={speaker.botId}
              size={22}
            />
            {speaker.name}
          </div>
        ) : null}
        <section
          data-testid="approval-stack"
          data-stack-key={group.key}
          aria-label={plural(count, { one: "# pending approval", other: "# pending approvals" })}
          className="flex min-w-0 items-center gap-1.5 text-label text-muted-foreground"
        >
          <Layers aria-hidden className="size-3.5 shrink-0" />
          <span
            data-testid="approval-stack-count"
            aria-live="polite"
            className="min-w-0 truncate font-medium tabular-nums"
          >
            {statusText}
          </span>
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            {!expanded
              ? steps.map(({ label, target, Icon }) => (
                  <Button
                    key={label}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={label}
                    disabled={!target}
                    onClick={() => target && onSelect(target.id)}
                  >
                    <Icon aria-hidden className="size-4 rtl:rotate-180" />
                  </Button>
                ))
              : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              onClick={onToggleExpanded}
              className="text-muted-foreground hover:text-foreground"
            >
              {expanded ? t`Collapse` : t`Show all`}
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}

export function ApprovalStackPeek({ layers }: { layers: 1 | 2 }) {
  return (
    <>
      {layers === 2 ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-4 bottom-0 h-5 rounded-2xl border border-border/50 bg-card/50"
        />
      ) : null}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-2 h-5 rounded-2xl border border-border/60 bg-card/75",
          layers === 2 ? "bottom-1.5" : "bottom-0",
        )}
      />
    </>
  );
}
