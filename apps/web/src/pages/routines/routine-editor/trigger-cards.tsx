import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type {
  Routine,
  RoutineEmailSenders,
  RoutineEventTrigger,
  RoutineEventWhere,
} from "@rakazo/contracts";
import {
  RESTOCK_VARIANT_MAX,
  ROUTINE_WATCH_MIN_MINUTES,
  WEBHOOK_SECRET_MAX_LENGTH,
  WEBHOOK_SECRET_MIN_LENGTH,
} from "@rakazo/contracts";
import type { WebhookPresetId } from "@rakazo/core/routine-presets";
import {
  mcpEventLabel,
  WEBHOOK_PRESET_FILTER_FIELD,
  WEBHOOK_PRESETS,
  webhookPresetById,
  webhookPresetFromFilters,
} from "@rakazo/core/routine-presets";
import { routineEventFieldText, routineMessageTriggerLabel } from "@rakazo/i18n/routine-event";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  Switch,
  Textarea,
} from "@rakazo/ui-web";
import {
  ChevronUp,
  Eye,
  GitBranch,
  Globe,
  Mail,
  MessageSquare,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { BotEmailAddressField } from "../../../components/BotEmailAddressField";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { InfoTooltip } from "../../../components/InfoTooltip";
import { authClient } from "../../../lib/auth/auth";
import { useSave } from "../../../lib/query/query";
import type { RoutineWatchDraft } from "../../../lib/routines/routine-draft";
import { InboundKeyRows } from "./inbound-key-rows";
import { McpEventFields, mcpFilterSummary, useMcpEventCatalog } from "./mcp-event-fields";

export function WatchTriggerCard({
  botId,
  watch,
  savedMcp,
  state,
  onChange,
  onRemove,
  children,
}: {
  botId: string;
  watch: RoutineWatchDraft;
  savedMcp: boolean;
  state: Routine["watchState"];
  onChange: (watch: RoutineWatchDraft) => void;
  onRemove: () => void;
  /** What narrows which changes start it. */
  children?: ReactNode;
}) {
  const { i18n, t } = useLingui();
  const id = useId();
  const mcp = watch.kind === "mcp";
  const catalog = useMcpEventCatalog(botId, watch);
  const { event, server } = catalog;
  const [editingTrigger, setEditingTrigger] = useState<boolean>();
  const configured = mcp && event && server;
  const collapsed = configured && !(editingTrigger ?? !savedMcp);
  const filters = collapsed ? mcpFilterSummary(watch, event.argumentFields) : null;
  const checkedAt = state ? new Date(state.checkedAt).toLocaleString(i18n.locale || "en") : "";
  const restock = state?.restock;
  const stock = !restock
    ? ""
    : restock.availability === "available"
      ? t`In stock`
      : restock.availability === "unavailable"
        ? t`Out of stock`
        : t`Stock unknown`;
  const status = !state
    ? null
    : state.outcome === "failed"
      ? t`Check failed: ${state.detail ?? ""}`
      : restock
        ? restock.price
          ? t`Last check ${checkedAt}: ${stock}, ${restock.price}`
          : t`Last check ${checkedAt}: ${stock}`
        : state.outcome === "changed"
          ? t`Last check ${checkedAt}: changed`
          : state.outcome === "unchanged" && state.detail
            ? t`Last check ${checkedAt}: ${state.detail}`
            : t`Last check ${checkedAt}: no changes`;
  return (
    <div className="rounded-xl border border-border p-3" data-testid="routine-watch-card">
      <div className="flex items-center gap-2.5 px-0.5">
        <Eye size={16} strokeWidth={1.6} className="text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 break-words text-body-lg text-foreground">
          {collapsed ? mcpEventLabel(event) : t`When something changes`}
        </div>
        {mcp ? (
          <InfoTooltip label={t`MCP events`}>
            {t`This routine checks a connected service for new events and runs when it finds a match.`}
          </InfoTooltip>
        ) : null}
        {collapsed ? (
          <Button variant="ghost" size="xs" onClick={() => setEditingTrigger(true)}>
            <Trans>Edit</Trans>
          </Button>
        ) : configured ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t`Hide trigger settings`}
            onClick={() => setEditingTrigger(false)}
          >
            <ChevronUp />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t`Remove change trigger`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>
      {collapsed ? (
        <div className="ps-7 break-words text-body-sm text-muted-foreground">
          {t`Via ${server.name}`}
          {filters?.single ? (
            <div>{t`${filters.single.label}: ${filters.single.value}`}</div>
          ) : filters?.count ? (
            <div>{plural(filters.count, { one: "# filter", other: "# filters" })}</div>
          ) : null}
        </div>
      ) : null}
      {!collapsed ? (
        <div className="mt-3 space-y-3">
          <OptionSelect<RoutineWatchDraft["kind"]>
            aria-label={t`What to watch`}
            value={watch.kind}
            onValueChange={(kind) =>
              onChange({
                ...watch,
                kind,
                ...(kind === "mcp" || watch.kind === "mcp" ? { args: "{}" } : {}),
              })
            }
            options={[
              { value: "files", label: t`Files or folders on the computer` },
              { value: "http", label: t`An HTTPS endpoint` },
              { value: "restock", label: t`A product restock` },
              { value: "command", label: t`A command's output` },
              { value: "tool", label: t`An integration tool` },
              { value: "mcp", label: t`An MCP event` },
            ]}
          />
          {watch.kind === "files" ? (
            <Textarea
              aria-label={t`Files or folders, one per line`}
              placeholder="reports/latest.csv"
              value={watch.paths}
              onChange={(e) => onChange({ ...watch, paths: e.target.value })}
              className="min-h-0"
            />
          ) : null}
          {watch.kind === "command" ? (
            <Input
              aria-label={t`Command`}
              placeholder="cat reports/status.json"
              value={watch.command}
              onChange={(e) => onChange({ ...watch, command: e.target.value })}
              className="font-mono text-body-sm"
            />
          ) : null}
          {watch.kind === "http" || watch.kind === "restock" ? (
            <Input
              aria-label={t`HTTPS URL`}
              type="url"
              placeholder={
                watch.kind === "restock"
                  ? "https://example.com/products/item"
                  : "https://example.com/status"
              }
              value={watch.url}
              onChange={(e) => onChange({ ...watch, url: e.target.value })}
              className="font-mono text-body-sm"
            />
          ) : null}
          {watch.kind === "restock" ? (
            <Field>
              <FieldLabel htmlFor={`${id}-variant`} className="font-normal text-muted-foreground">
                <Trans>Variant (optional)</Trans>
              </FieldLabel>
              <Input
                id={`${id}-variant`}
                placeholder="Blue / M"
                maxLength={RESTOCK_VARIANT_MAX}
                value={watch.variant}
                onChange={(e) => onChange({ ...watch, variant: e.target.value })}
              />
            </Field>
          ) : null}
          {watch.kind === "tool" ? (
            <>
              <Input
                aria-label={t`Tool name`}
                placeholder="brain_changed"
                value={watch.tool}
                onChange={(e) => onChange({ ...watch, tool: e.target.value })}
                className="font-mono text-body-sm"
              />
              <Textarea
                aria-label={t`Tool arguments (JSON)`}
                value={watch.args}
                onChange={(e) => onChange({ ...watch, args: e.target.value })}
                rows={2}
                className="font-mono text-body-sm"
              />
            </>
          ) : null}
          {watch.kind === "mcp" ? (
            <McpEventFields catalog={catalog} watch={watch} onChange={onChange} />
          ) : null}
          {!mcp || event ? (
            <Field orientation="horizontal" className="w-fit text-body text-muted-foreground">
              <FieldLabel htmlFor={`${id}-every`} className="font-normal text-muted-foreground">
                <Trans>Check every</Trans>
              </FieldLabel>
              <Input
                id={`${id}-every`}
                aria-describedby={`${id}-every-unit`}
                type="number"
                min={ROUTINE_WATCH_MIN_MINUTES}
                max={1440}
                value={watch.everyMinutes || ""}
                onChange={(e) =>
                  onChange({
                    ...watch,
                    everyMinutes: Number(e.target.value),
                  })
                }
                onBlur={() =>
                  onChange({
                    ...watch,
                    everyMinutes: Math.min(
                      1440,
                      Math.max(ROUTINE_WATCH_MIN_MINUTES, Math.round(watch.everyMinutes)),
                    ),
                  })
                }
                className="w-20"
              />
              <span id={`${id}-every-unit`}>
                <Trans>minutes</Trans>
              </span>
            </Field>
          ) : null}
          {watch.kind !== "files" && watch.kind !== "mcp" && watch.kind !== "restock" ? (
            <Field>
              <FieldLabel htmlFor={`${id}-track`} className="font-normal text-muted-foreground">
                <Trans>Fields to compare (optional)</Trans>
              </FieldLabel>
              <Input
                id={`${id}-track`}
                placeholder="id, modifiedTime"
                value={watch.track}
                onChange={(e) => onChange({ ...watch, track: e.target.value })}
                className="font-mono text-body-sm"
              />
            </Field>
          ) : null}
          {watch.kind !== "mcp" ? (
            <div className="flex items-center gap-2">
              <Field orientation="horizontal" className="w-fit">
                <Switch
                  id={`${id}-loud`}
                  checked={watch.loud}
                  onCheckedChange={(loud) => onChange({ ...watch, loud })}
                />
                <FieldLabel htmlFor={`${id}-loud`} className="font-normal text-muted-foreground">
                  <Trans>Report unchanged checks</Trans>
                </FieldLabel>
              </Field>
              <InfoTooltip label={t`Report unchanged checks`}>
                {t`Post a chat message when a check finds no changes. The routine won't run.`}
              </InfoTooltip>
            </div>
          ) : null}
        </div>
      ) : null}
      {status ? (
        <p
          data-testid="routine-watch-status"
          className={`mt-2 text-body-sm ${state?.outcome === "failed" ? "text-destructive" : "text-muted-foreground/80"}`}
        >
          {status}
        </p>
      ) : null}
      {children}
    </div>
  );
}

export function MessageTriggerCard({
  provider,
  onRemove,
  children,
}: {
  provider: string;
  onRemove: () => void;
  /** What narrows its events. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const label = routineMessageTriggerLabel(provider);
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-center gap-2.5 px-0.5">
        <MessageSquare size={16} strokeWidth={1.6} className="text-muted-foreground" aria-hidden />
        <span className="flex-1 text-body-lg text-foreground">{label}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t`Remove message trigger`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>
      <p className="mt-2.5 text-body text-muted-foreground/70">
        <Trans>Runs when this bot receives a verified message from this provider.</Trans>
      </p>
      {children}
    </div>
  );
}

export function EmailTriggerCard({
  bot,
  domain,
  address,
  senders,
  onChange,
  onRemove,
  children,
}: {
  bot: { id: string; name: string };
  /** Null while loading, or when this server no longer receives email. */
  domain: string | null;
  address: string | null;
  senders: RoutineEmailSenders;
  onChange: (senders: RoutineEmailSenders) => void;
  onRemove: () => void;
  /** What narrows its events. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const ownerEmail = authClient.useSession().data?.user.email ?? "";
  const ownerDomain = ownerEmail.slice(ownerEmail.lastIndexOf("@") + 1);

  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-center gap-2.5 px-0.5">
        <Mail size={16} strokeWidth={1.6} className="text-muted-foreground" aria-hidden />
        <span className="flex-1 text-body-lg text-foreground">
          <Trans>When an email arrives</Trans>
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t`Remove email trigger`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>
      {domain ? (
        <div className="mt-2.5 space-y-2.5 text-body">
          <BotEmailAddressField bot={bot} domain={domain} address={address} />
          {ownerDomain ? (
            <OptionSelect<RoutineEmailSenders>
              aria-label={t`Who can start it`}
              value={senders}
              onValueChange={onChange}
              options={[
                { value: "owner", label: t`Only me` },
                { value: "domain", label: t`Anyone at @${ownerDomain}` },
              ]}
            />
          ) : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export function InboundTriggerCard({
  kind,
  saved,
  path,
  secret,
  configured,
  preset,
  onPresetChange,
  onSetSecret,
  onRemove,
  onRotate,
  onReveal,
  onHide,
  children,
}: {
  kind: "webhook" | "github";
  saved: boolean;
  path: string;
  secret: string | null;
  configured: boolean;
  preset?: WebhookPresetId | null;
  onPresetChange?: (preset: WebhookPresetId | null) => void;
  onSetSecret?: (secret: string) => Promise<boolean>;
  onRemove: () => void;
  onRotate: () => void;
  onReveal: () => void;
  onHide: () => void;
  /** What narrows its events. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const id = useId();
  const [editingSecret, setEditingSecret] = useState(false);
  const [confirmingSecret, setConfirmingSecret] = useState(false);
  const [customSecret, setCustomSecret] = useState("");
  const saveSecret = useSave({
    save: async (value: string) => (onSetSecret ? onSetSecret(value) : false),
    onSaved: (ok) => {
      setConfirmingSecret(false);
      if (ok) {
        setCustomSecret("");
        setEditingSecret(false);
      }
    },
  });
  const selectedPreset = kind === "webhook" ? webhookPresetById(preset) : undefined;
  const presetHeader = selectedPreset?.signatureHeader;
  const presetFields = selectedPreset?.fields.join(", ");
  const trimmedSecret = customSecret.trim();
  const canSaveSecret =
    trimmedSecret.length >= WEBHOOK_SECRET_MIN_LENGTH &&
    trimmedSecret.length <= WEBHOOK_SECRET_MAX_LENGTH &&
    !saveSecret.pending;
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-center gap-2.5 px-0.5">
        {kind === "github" ? (
          <GitBranch size={16} strokeWidth={1.6} className="text-muted-foreground" aria-hidden />
        ) : (
          <Globe size={16} strokeWidth={1.6} className="text-muted-foreground" aria-hidden />
        )}
        <span className="flex-1 text-body-lg text-foreground">
          {kind === "github" ? (
            <Trans>Git event</Trans>
          ) : selectedPreset ? (
            t`${selectedPreset.name} webhook`
          ) : (
            <Trans>When a webhook fires</Trans>
          )}
        </span>
        {saved && configured ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t`Key options`}
                  className="text-muted-foreground"
                />
              }
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto">
              <DropdownMenuItem onClick={onRotate}>
                <RefreshCw />
                <Trans>Rotate key</Trans>
              </DropdownMenuItem>
              {kind === "webhook" && onSetSecret ? (
                <DropdownMenuItem onClick={() => setEditingSecret(true)}>
                  <Trans>Use existing secret</Trans>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={kind === "github" ? t`Remove Git event` : t`Remove webhook`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>
      {kind === "webhook" && onPresetChange ? (
        <Field orientation="horizontal" className="mt-2.5 w-fit">
          <FieldLabel htmlFor={`${id}-format`} className="font-normal text-muted-foreground">
            <Trans>Format</Trans>
          </FieldLabel>
          <OptionSelect<string>
            id={`${id}-format`}
            aria-label={t`Format`}
            value={selectedPreset?.id ?? "custom"}
            onValueChange={(value) =>
              onPresetChange(value === "custom" ? null : (webhookPresetById(value)?.id ?? null))
            }
            options={[
              { value: "custom", label: t`Custom` },
              ...WEBHOOK_PRESETS.map((item) => ({ value: item.id, label: item.name })),
            ]}
          />
        </Field>
      ) : null}
      {saved && configured ? (
        <InboundKeyRows
          kind={selectedPreset ? "secret" : kind}
          path={path}
          secret={secret}
          onReveal={onReveal}
          onHide={onHide}
          className="mt-2.5"
        />
      ) : (
        <p className="mt-1.5 px-0.5 text-body-sm text-muted-foreground">
          <Trans>Available after saving</Trans>
        </p>
      )}
      {editingSecret && onSetSecret ? (
        <div className="mt-2.5 space-y-2 rounded-lg border border-border p-2.5">
          <Field>
            <FieldLabel htmlFor={`${id}-custom-secret`} className="font-normal">
              <Trans>Signing secret</Trans>
            </FieldLabel>
            <Input
              id={`${id}-custom-secret`}
              type="password"
              autoComplete="off"
              value={customSecret}
              maxLength={WEBHOOK_SECRET_MAX_LENGTH}
              onChange={(event) => setCustomSecret(event.target.value)}
            />
          </Field>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              disabled={!canSaveSecret}
              onClick={() =>
                configured ? setConfirmingSecret(true) : saveSecret.run(trimmedSecret)
              }
            >
              {saveSecret.pending ? t`Saving…` : t`Save secret`}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={saveSecret.pending}
              onClick={() => {
                setConfirmingSecret(false);
                setCustomSecret("");
                setEditingSecret(false);
              }}
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </div>
      ) : null}
      {confirmingSecret && onSetSecret ? (
        <ConfirmDialog
          onCancel={() => setConfirmingSecret(false)}
          title={<Trans>Replace bot signing secret?</Trans>}
          description={
            <Trans>
              This immediately replaces the secret shared by all webhook and Git event routines on
              this bot, even if you discard this draft.
            </Trans>
          }
          confirmLabel={saveSecret.pending ? t`Saving…` : t`Replace secret`}
          busy={saveSecret.pending}
          onConfirm={() => saveSecret.run(trimmedSecret)}
        />
      ) : null}
      {presetHeader && presetFields ? (
        <div className="mt-2 space-y-0.5 px-0.5 text-body-sm text-muted-foreground">
          <p>
            <Trans>
              Signed with <span className="font-mono text-label">{presetHeader}</span>
            </Trans>
          </p>
          <p>
            <Trans>
              Filter fields: <span className="font-mono text-label">{presetFields}</span>
            </Trans>
          </p>
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** The words one trigger's events must contain, any one of them, to start the routine. */
export function EventContainsField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  return (
    <Field className="mt-2.5">
      <FieldLabel htmlFor={id} className="font-normal">
        <Trans>Only when it contains</Trans>
      </FieldLabel>
      <Input
        id={id}
        value={value}
        placeholder={t`invoice, past due`}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** A trigger's field conditions in words, each removable. They are set by asking the bot. */
export function EventWhereList({
  trigger,
  where,
  onRemove,
}: {
  trigger: RoutineEventTrigger;
  where: RoutineEventWhere;
  onRemove: (field: string) => void;
}) {
  const { t, i18n } = useLingui();
  const fields = Object.entries(where).filter(
    ([field]) =>
      !(
        trigger === "webhook" &&
        field === WEBHOOK_PRESET_FILTER_FIELD &&
        webhookPresetFromFilters({ webhook: { where } }) !== null
      ),
  );
  if (fields.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1">
      {fields.map(([field, values]) => {
        const condition = routineEventFieldText(trigger, field, values, i18n.locale);
        return (
          <li
            key={field}
            className="flex items-center gap-2 px-0.5 text-body text-muted-foreground"
          >
            <span className="min-w-0 flex-1 break-words">{condition}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t`Remove the condition ${condition}`}
              onClick={() => onRemove(field)}
              className="text-muted-foreground"
            >
              <X />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
