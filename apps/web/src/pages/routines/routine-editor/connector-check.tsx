import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type {
  RoutineConnectorCheckResult,
  RoutineConnectorRequirement,
  RpcInput,
} from "@rakazo/contracts";
import {
  connectCatalogItem,
  hasRoutineConnectorSignal,
  MCP_SOURCE_PRESETS,
  mcpPresetInstallInput,
  missingRoutineConnectors,
} from "@rakazo/core";
import { fetchFresh } from "@rakazo/core/query";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Button, SectionHeading, Spinner, toast } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import { connectMcpEndpoint, connectMcpOauth } from "../../../lib/integrations/mcp-connect";
import { useSpaceQueries } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import type { RoutineDraftState } from "../../../lib/routines/routine-draft";
import { watchFromDraft } from "../../../lib/routines/routine-draft";

const DEBOUNCE_MS = 250;

type RoutineConnectorCheckInput = RpcInput<"routines/checkConnectors">;

function routineConnectorCheckInput(
  botId: string,
  draft: RoutineDraftState,
): RoutineConnectorCheckInput {
  const watchResult = draft.watch ? watchFromDraft(draft.watch) : null;
  const watch = watchResult && "watch" in watchResult ? watchResult.watch : null;
  return {
    botId,
    name: draft.name,
    prompt: draft.prompt,
    messageProvider: draft.messageProvider,
    watch,
  };
}

/**
 * Queries the backend for required connectors and their live status as the routine draft changes.
 * Debounces text typing with `useTimeout` and refreshes immediately when Integrations closes.
 */
export function useRoutineConnectorCheck({
  botId,
  draft,
  enabled,
  integrationsOpen = false,
}: {
  botId: string;
  draft: RoutineDraftState;
  enabled: boolean;
  integrationsOpen?: boolean;
}) {
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const liveInput = useMemo(() => routineConnectorCheckInput(botId, draft), [botId, draft]);
  const liveKey = JSON.stringify(liveInput);
  const [settled, setSettled] = useState(() => ({ key: liveKey, input: liveInput }));

  // Trigger changes check right away; typing debounces briefly to keep RPC traffic quiet.
  const triggerKey = JSON.stringify({
    botId: liveInput.botId,
    messageProvider: liveInput.messageProvider,
    watch: liveInput.watch,
  });
  const prevTriggerKey = useRef(triggerKey);
  if (prevTriggerKey.current !== triggerKey) {
    prevTriggerKey.current = triggerKey;
    if (settled.key !== liveKey) {
      setSettled({ key: liveKey, input: liveInput });
    }
  }

  const waitingDebounce = enabled && settled.key !== liveKey;
  useTimeout(
    () => setSettled({ key: liveKey, input: liveInput }),
    waitingDebounce ? DEBOUNCE_MS : null,
    liveKey,
  );

  const activeInput = settled.input;
  const shouldQuery = enabled && hasRoutineConnectorSignal(activeInput);
  const options = queries.routines.checkConnectors.queryOptions({ input: activeInput });
  const query = useQuery({
    ...options,
    enabled: shouldQuery,
    staleTime: 15_000,
    refetchOnWindowFocus: "always",
  });

  const recheck = useCallback(async (): Promise<RoutineConnectorCheckResult | null> => {
    const freshInput = routineConnectorCheckInput(botId, draft);
    setSettled({ key: JSON.stringify(freshInput), input: freshInput });
    if (!hasRoutineConnectorSignal(freshInput)) {
      return { ready: true, connectors: [] };
    }
    const freshOptions = queries.routines.checkConnectors.queryOptions({ input: freshInput });
    const result = await fetchFresh(queryClient, freshOptions);
    return result ?? null;
  }, [botId, draft, queries, queryClient]);

  // Leaving the Integrations overlay refreshes required connector statuses at once.
  const wasIntegrationsOpen = useRef(integrationsOpen);
  useEffect(() => {
    if (wasIntegrationsOpen.current && !integrationsOpen && enabled && shouldQuery) {
      void bestEffort("refresh routine connector check", fetchFresh(queryClient, options));
    }
    wasIntegrationsOpen.current = integrationsOpen;
  }, [enabled, integrationsOpen, options, queryClient, shouldQuery]);

  const data: RoutineConnectorCheckResult | null = shouldQuery
    ? (query.data ?? null)
    : { ready: true, connectors: [] };

  return {
    data,
    checking: waitingDebounce || (shouldQuery && query.isFetching),
    error: shouldQuery && query.isError ? query.error : null,
    recheck,
  };
}

function statusText(
  status: RoutineConnectorRequirement["status"],
  t: ReturnType<typeof useLingui>["t"],
): string {
  switch (status) {
    case "connected":
      return t`Connected`;
    case "needs_reconnect":
      return t`Reconnect needed`;
    case "pending":
      return t`Pending sign-in`;
    case "unavailable":
      return t`Unavailable`;
    default:
      return t`Not connected`;
  }
}

function actionLabel(
  item: RoutineConnectorRequirement,
  busy: boolean,
  t: ReturnType<typeof useLingui>["t"],
): string {
  if (busy) return t`Connecting…`;
  if (item.status === "needs_reconnect") return t`Reconnect`;
  if (
    item.connectTarget?.kind === "mcp_server" &&
    item.connectTarget.needsAssignment &&
    !item.connectTarget.needsOAuth
  ) {
    return t`Enable`;
  }
  if (
    item.connectTarget?.kind === "messaging" ||
    item.connectTarget?.kind === "integrations" ||
    item.connectTarget === null
  ) {
    return t`Integrations`;
  }
  return t`Connect`;
}

export function RoutineConnectorCheck({
  botId,
  check,
  checking,
  error,
  blocked,
  readOnly,
  guided,
  hasDraftContent,
  saving,
  onRecheck,
  onOpenIntegrations,
  onSavePaused,
}: {
  botId: string;
  check: RoutineConnectorCheckResult | null;
  checking: boolean;
  error: unknown;
  blocked: boolean;
  readOnly: boolean;
  guided: boolean;
  hasDraftContent: boolean;
  saving: boolean;
  onRecheck: () => Promise<RoutineConnectorCheckResult | null>;
  onOpenIntegrations?: () => void;
  onSavePaused?: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [connectingKey, setConnectingKey] = useState<string | null>(null);
  const attempt = useRef<AbortController | null>(null);

  useEffect(() => () => attempt.current?.abort(), []);

  const connectors = check?.connectors ?? [];
  const missing = missingRoutineConnectors(check);

  async function handleConnect(item: RoutineConnectorRequirement) {
    const target = item.connectTarget;
    if (!target || target.kind === "integrations" || target.kind === "messaging") {
      onOpenIntegrations?.();
      return;
    }

    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setConnectingKey(item.key);
    try {
      if (target.kind === "catalog") {
        const result = await connectCatalogItem(
          {
            connectorId: target.connectorId,
            slug: target.provider,
            name: item.name,
            logo: item.logo,
            connected: false,
            noAuth: false,
          },
          [],
          {
            begin: (input) =>
              target.reconnectConnectionId
                ? rpc.connections.reconnectOrganization({
                    connectionId: target.reconnectConnectionId,
                  })
                : rpc.connections.begin(input),
            complete: (input) => rpc.connections.complete(input),
            openUrl: (url) => window.open(url, "rakazo-routine-connect", "noopener,noreferrer"),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        if (result.status === "connected") {
          toast.success(t`Connected ${item.name}`);
        }
        await onRecheck();
        return;
      }

      if (target.kind === "mcp_preset") {
        const preset = MCP_SOURCE_PRESETS.find((entry) => entry.id === target.presetId);
        if (preset?.signIn && preset.url) {
          const outcome = await connectMcpEndpoint({
            name: preset.name,
            endpoint: preset.url,
            botId,
          });
          if (controller.signal.aborted) return;
          if (outcome === "connected" || outcome === "already_connected") {
            toast.success(t`Connected ${item.name}`);
            await onRecheck();
          }
          return;
        }
        if (preset?.noAuth && preset.url) {
          await rpc.capabilities.install(
            mcpPresetInstallInput({ id: preset.id, name: preset.name, url: preset.url }),
          );
          if (controller.signal.aborted) return;
          toast.success(t`Connected ${item.name}`);
          await onRecheck();
          return;
        }
        onOpenIntegrations?.();
        return;
      }

      if (target.kind === "mcp_server") {
        if (target.needsOAuth) {
          const outcome = await connectMcpOauth(target.serverId);
          if (controller.signal.aborted) return;
          if (outcome === "cancelled") return;
        }
        if (target.needsAssignment) {
          const current = await rpc.mcp.assignments.list({ botId });
          if (controller.signal.aborted) return;
          const next = [
            ...current.map((row) => ({
              serverId: row.serverId,
              allowAllTools: row.allowAllTools,
              allowedTools: row.allowedTools,
            })),
            ...(current.some((row) => row.serverId === target.serverId)
              ? []
              : [{ serverId: target.serverId, allowAllTools: true, allowedTools: [] }]),
          ];
          await rpc.mcp.assignments.replace({ botId, assignments: next });
        }
        toast.success(t`Connected ${item.name}`);
        await onRecheck();
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        toast.error(errorText(cause, t`Could not connect ${item.name}`));
      }
    } finally {
      if (attempt.current === controller) attempt.current = null;
      setConnectingKey((current) => (current === item.key ? null : current));
    }
  }

  // Outside the guided flow, stay hidden when nothing needs attention and no connectors apply.
  if (!guided && connectors.length === 0 && !error && !blocked) return null;
  if (guided && !hasDraftContent && connectors.length === 0 && !error) return null;

  return (
    <div data-testid="routine-connector-check" className="mt-5">
      <div className="flex items-center justify-between gap-2">
        <SectionHeading variant="label">
          <Trans>Connectors</Trans>
        </SectionHeading>
        <div className="flex items-center gap-1.5">
          {checking ? (
            <Spinner
              className="size-3.5 text-muted-foreground"
              aria-label={t`Checking connectors…`}
            />
          ) : connectors.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t`Recheck connectors`}
              onClick={() => void onRecheck()}
              className="text-muted-foreground"
            >
              <RefreshCw className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <Notice tone="warning" className="mt-2">
          <Trans>Could not check required connectors right now.</Trans>
        </Notice>
      ) : null}

      {connectors.length > 0 ? (
        <ul className="mt-2 divide-y divide-border rounded-xl border border-border">
          {connectors.map((item) => {
            const connected = item.status === "connected";
            const busy = connectingKey === item.key;
            const statusTone =
              item.status === "connected"
                ? "text-muted-foreground"
                : item.status === "needs_reconnect" || item.status === "unavailable"
                  ? "text-destructive"
                  : "text-warning";
            const canAct =
              !readOnly &&
              !connected &&
              (item.connectTarget?.kind === "catalog" ||
                item.connectTarget?.kind === "mcp_preset" ||
                item.connectTarget?.kind === "mcp_server" ||
                Boolean(onOpenIntegrations));

            return (
              <li
                key={item.key}
                data-testid="routine-connector-row"
                className="flex items-center gap-2.5 px-3 py-2.5"
              >
                {item.logo ? (
                  <img
                    src={item.logo}
                    alt=""
                    className="size-6 shrink-0 rounded-md bg-favicon-plate object-contain p-0.5"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-label font-medium text-foreground"
                  >
                    {Array.from(item.name)[0]?.toUpperCase() ?? "?"}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-foreground">
                    {item.name}
                  </span>
                  <span className={`block text-label ${statusTone}`}>
                    {statusText(item.status, t)}
                  </span>
                </span>
                {connected ? (
                  <Check aria-hidden className="size-4 shrink-0 text-success" strokeWidth={2} />
                ) : canAct ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy || connectingKey !== null}
                    onClick={() => void handleConnect(item)}
                  >
                    {actionLabel(item, busy, t)}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : guided && hasDraftContent && !checking && !error ? (
        <p className="mt-2 text-body-sm text-muted-foreground">
          <Trans>No app connections needed.</Trans>
        </p>
      ) : null}

      {blocked && missing.length > 0 ? (
        <div className="mt-2.5 space-y-2">
          <Notice tone="warning">
            <Trans>
              Connect missing apps before turning this routine on, or save it paused for later.
            </Trans>
          </Notice>
          {onSavePaused && !readOnly ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={onSavePaused}
            >
              <Trans>Save paused</Trans>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
