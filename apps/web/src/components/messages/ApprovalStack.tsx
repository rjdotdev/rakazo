import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@rakazo/contracts";
import type { ApprovalStackGroup, ApprovalStackMessage } from "@rakazo/core";
import { BotAvatar, Button, cn, resolvePersonaColorDef } from "@rakazo/ui-web";
import { ChevronLeft, ChevronRight, Layers } from "lucide-react";
import type { ReactNode } from "react";
import { useId, useLayoutEffect, useState } from "react";

type ApprovalStackSpeaker = {
  name: string;
  botId?: string;
  color: string;
  avatarSet?: BotAvatarSet;
};

export function ApprovalStack<T extends ApprovalStackMessage>({
  group,
  speaker,
  revealMessageId,
  onReveal,
  renderMessage,
}: {
  group: ApprovalStackGroup<T>;
  speaker?: ApprovalStackSpeaker;
  revealMessageId?: string;
  onReveal?: () => void;
  renderMessage: (message: T) => ReactNode;
}) {
  const { t } = useLingui();
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { messages } = group;
  const count = messages.length;
  const selectedIndex = selectedId
    ? messages.findIndex((message) => message.id === selectedId)
    : -1;
  const activeIndex = selectedIndex === -1 ? 0 : selectedIndex;

  const revealIndex =
    revealMessageId != null ? messages.findIndex((message) => message.id === revealMessageId) : -1;
  const hiddenReveal = revealIndex !== -1 && !expanded && revealIndex !== activeIndex;
  if (hiddenReveal) setSelectedId(revealMessageId!);

  useLayoutEffect(() => {
    if (revealIndex !== -1 && (expanded || revealIndex === activeIndex)) onReveal?.();
  }, [revealIndex, expanded, activeIndex, onReveal]);

  const statusText = expanded
    ? plural(count, { one: "# approval", other: "# approvals" })
    : t`${activeIndex + 1} of ${count}`;

  return (
    <>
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
        aria-label={plural(count, {
          one: "# pending approval",
          other: "# pending approvals",
        })}
        className="flex w-full min-w-0 max-w-lg flex-col gap-1.5"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
          <Layers aria-hidden className="size-3.5 shrink-0" />
          <span
            data-testid="approval-stack-count"
            aria-live="polite"
            className="min-w-0 truncate font-medium tabular-nums"
          >
            {statusText}
          </span>
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            {!expanded ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Previous approval`}
                  disabled={activeIndex === 0}
                  onClick={() => {
                    const prev = messages[activeIndex - 1];
                    if (prev) setSelectedId(prev.id);
                  }}
                >
                  <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Next approval`}
                  disabled={activeIndex >= count - 1}
                  onClick={() => {
                    const next = messages[activeIndex + 1];
                    if (next) setSelectedId(next.id);
                  }}
                >
                  <ChevronRight aria-hidden className="size-4 rtl:rotate-180" />
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setExpanded((current) => !current)}
              className="text-muted-foreground hover:text-foreground"
            >
              {expanded ? t`Collapse` : t`Show all`}
            </Button>
          </div>
        </div>

        <div
          id={panelId}
          data-testid={expanded ? "approval-stack-list" : undefined}
          className={cn(
            expanded ? "flex flex-col gap-2" : "relative",
            !expanded && (count >= 3 ? "pb-3" : "pb-1.5"),
          )}
        >
          {!expanded && count >= 3 ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-4 bottom-0 h-5 rounded-2xl border border-border/50 bg-card/50"
            />
          ) : null}
          {!expanded ? (
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-2 h-5 rounded-2xl border border-border/60 bg-card/75",
                count >= 3 ? "bottom-1.5" : "bottom-0",
              )}
            />
          ) : null}
          {messages.map((message, index) => {
            const isHidden = !expanded && index !== activeIndex;
            return (
              <div
                key={message.id}
                data-message-id={message.id}
                hidden={isHidden}
                className={isHidden ? "hidden" : expanded ? "min-w-0" : "relative z-[1] min-w-0"}
              >
                {renderMessage(message)}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
