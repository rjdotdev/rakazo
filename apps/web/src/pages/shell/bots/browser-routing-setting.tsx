import { Trans, useLingui } from "@lingui/react/macro";
import { BrowserEgressHosts, BrowserEgressProxyUrl } from "@rakazo/contracts";
import {
  Button,
  FieldError,
  Input,
  Label,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { desktopBridge } from "../../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../../lib/query/query";

type RoutingMode = "cloud" | "desktop" | "proxy";

type SaveAction =
  | { mode: "cloud" }
  | { mode: "desktop"; hosts: string[] }
  | {
      mode: "proxy";
      url: string;
      username?: string;
      password?: string;
      keepPassword?: boolean;
      hosts: string[];
    };

function splitEmbeddedProxyCredentials(raw: string): {
  url: string;
  username?: string;
  password?: string;
} {
  const parsed = URL.parse(raw.trim());
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return { url: raw };
  if (!parsed.username && !parsed.password) return { url: raw };
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  return { url: parsed.origin, username, password };
}

export function BrowserRoutingSetting({ botId }: { botId: string }) {
  const { t } = useLingui();
  const device = desktopBridge()?.device;
  const query = useSpaceQueries().bots.browserEgress.queryOptions({ input: { botId } });
  const setting = useQuery(query);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<RoutingMode>("cloud");
  const [hosts, setHosts] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [proxyUsername, setProxyUsername] = useState("");
  const [proxyPassword, setProxyPassword] = useState("");
  const hostsInputId = useId();
  const hostsErrorId = useId();
  const proxyUrlId = useId();
  const proxyUrlErrorId = useId();
  const proxyUsernameId = useId();
  const proxyPasswordId = useId();

  const saved = setting.data?.setting;
  const savedProxy = saved && "kind" in saved && saved.kind === "proxy" ? saved : null;
  const savedDesktop = saved && !("kind" in saved) ? saved : null;
  const eligible = setting.data?.available === true;
  const desktopAvailable = Boolean(
    device?.setBrowserEgress && eligible && setting.data?.desktopAvailable !== false,
  );
  const proxyAvailable = eligible;

  const sites = BrowserEgressHosts.safeParse(hosts.split(/[\s,]+/).filter(Boolean));
  const sitesInvalid = !sites.success && hosts.trim() !== "";
  const parsedProxyUrl = BrowserEgressProxyUrl.safeParse(proxyUrl);
  const proxyUrlInvalid = !parsedProxyUrl.success && proxyUrl.trim() !== "";

  const save = useSave({
    save: async (action: SaveAction, rpc) => {
      if (action.mode === "cloud") {
        if (!saved) return true;
        await rpc.bots.clearBrowserEgress({ botId });
        return true;
      }
      if (action.mode === "proxy") {
        await rpc.bots.setBrowserEgressProxy({
          botId,
          url: action.url,
          username: action.username,
          password: action.password,
          keepPassword: action.keepPassword,
          hosts: action.hosts,
        });
        return true;
      }
      if (!(await device?.state())?.deviceId) {
        throw new Error(t`Pair this computer in Computers settings first.`);
      }
      return Boolean(await device?.setBrowserEgress?.(botId, action.hosts));
    },
    stale: [query.queryKey],
    failed: t`Could not save browser routing`,
    onSaved: (changed) => {
      if (!changed) return;
      setOpen(false);
      toast.success(t`Saved`);
    },
  });

  if (!eligible && !saved) return null;

  const modes: Array<{ value: RoutingMode; label: string }> = [
    { value: "cloud", label: t`Cloud` },
    ...(desktopAvailable || savedDesktop
      ? [{ value: "desktop" as const, label: t`Paired computer` }]
      : []),
    ...(proxyAvailable || savedProxy ? [{ value: "proxy" as const, label: t`Proxy` }] : []),
  ];

  const currentLabel =
    savedProxy && eligible ? (
      <Trans>Proxy</Trans>
    ) : savedDesktop && eligible ? (
      <Trans>Paired computer</Trans>
    ) : (
      <Trans>Cloud</Trans>
    );

  const canConfirm =
    mode === "cloud"
      ? Boolean(saved)
      : mode === "proxy"
        ? proxyAvailable && parsedProxyUrl.success && sites.success
        : desktopAvailable && sites.success;

  const handleProxyUrlChange = (value: string) => {
    const split = splitEmbeddedProxyCredentials(value);
    setProxyUrl(split.url);
    if (split.username !== undefined) setProxyUsername(split.username);
    if (split.password !== undefined) setProxyPassword(split.password);
  };

  return (
    <div className="flex min-h-12 items-center justify-between gap-3 text-body">
      <span>
        <Trans>Browser routing</Trans>
      </span>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          const initialMode: RoutingMode = savedProxy
            ? "proxy"
            : savedDesktop
              ? desktopAvailable
                ? "desktop"
                : "cloud"
              : desktopAvailable
                ? "desktop"
                : "proxy";
          setMode(initialMode);
          setHosts(saved?.hosts.join("\n") ?? "");
          setProxyUrl(savedProxy?.url ?? "");
          setProxyUsername(savedProxy?.username ?? "");
          setProxyPassword("");
          setOpen(true);
        }}
      >
        {currentLabel}
      </Button>
      <ConfirmDialog
        open={open}
        onCancel={() => setOpen(false)}
        title={<Trans>Browser routing</Trans>}
        description={
          mode === "desktop" && desktopAvailable ? (
            <Trans>
              If this computer is offline when a run starts, the bot browses from the cloud.
            </Trans>
          ) : undefined
        }
        variant="default"
        busy={save.pending}
        confirmDisabled={!canConfirm}
        confirmLabel={mode === "cloud" ? <Trans>Use cloud only</Trans> : <Trans>Save</Trans>}
        onConfirm={() => {
          if (mode === "cloud") {
            save.run({ mode: "cloud" });
            return;
          }
          if (mode === "proxy" && proxyAvailable && parsedProxyUrl.success && sites.success) {
            save.run({
              mode: "proxy",
              url: parsedProxyUrl.data,
              username: proxyUsername.trim() || undefined,
              password: proxyPassword || undefined,
              keepPassword: Boolean(savedProxy?.hasPassword && !proxyPassword),
              hosts: [...new Set(sites.data)],
            });
            return;
          }
          if (mode === "desktop" && desktopAvailable && sites.success) {
            save.run({ mode: "desktop", hosts: [...new Set(sites.data)] });
          }
        }}
      >
        <div className="space-y-3">
          {modes.length > 1 ? (
            <ToggleGroup
              value={[mode]}
              disabled={save.pending}
              spacing={1}
              variant="segmented"
              size="sm"
              className="grid w-full gap-1"
              style={{ gridTemplateColumns: `repeat(${modes.length}, minmax(0, 1fr))` }}
              onValueChange={([next]) => {
                if (next === "cloud" || next === "desktop" || next === "proxy") setMode(next);
              }}
            >
              {modes.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value}>
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          ) : null}

          {mode === "proxy" ? (
            <div className="space-y-2">
              <div className="space-y-1">
                <Label htmlFor={proxyUrlId}>
                  <Trans>Proxy URL</Trans>
                </Label>
                <Input
                  id={proxyUrlId}
                  value={proxyUrl}
                  onChange={(event) => handleProxyUrlChange(event.target.value)}
                  placeholder="http://proxy.example.com:8080"
                  disabled={!proxyAvailable || save.pending}
                  autoComplete="off"
                  aria-invalid={proxyUrlInvalid || undefined}
                  aria-describedby={proxyUrlInvalid ? proxyUrlErrorId : undefined}
                />
                {proxyUrlInvalid ? (
                  <FieldError id={proxyUrlErrorId}>
                    <Trans>Enter a public http:// or https:// proxy address.</Trans>
                  </FieldError>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor={proxyUsernameId}>
                    <Trans>Username</Trans>
                  </Label>
                  <Input
                    id={proxyUsernameId}
                    value={proxyUsername}
                    onChange={(event) => setProxyUsername(event.target.value)}
                    placeholder={t`Optional`}
                    disabled={!proxyAvailable || save.pending}
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={proxyPasswordId}>
                    <Trans>Password</Trans>
                  </Label>
                  <Input
                    id={proxyPasswordId}
                    type="password"
                    value={proxyPassword}
                    onChange={(event) => setProxyPassword(event.target.value)}
                    placeholder={savedProxy?.hasPassword ? t`Saved` : t`Optional`}
                    disabled={!proxyAvailable || save.pending}
                    autoComplete="new-password"
                  />
                </div>
              </div>
            </div>
          ) : null}

          {mode !== "cloud" ? (
            <div className="space-y-1">
              <Label htmlFor={hostsInputId}>
                <Trans>Only these sites (optional)</Trans>
              </Label>
              <Textarea
                id={hostsInputId}
                value={hosts}
                onChange={(event) => setHosts(event.target.value)}
                placeholder={t`All public sites`}
                disabled={
                  save.pending ||
                  (mode === "desktop" && !desktopAvailable) ||
                  (mode === "proxy" && !proxyAvailable)
                }
                aria-invalid={sitesInvalid || undefined}
                aria-describedby={sitesInvalid ? hostsErrorId : undefined}
              />
              {sitesInvalid ? (
                <FieldError id={hostsErrorId}>
                  <Trans>Enter up to 20 site names such as www.example.com.</Trans>
                </FieldError>
              ) : null}
            </div>
          ) : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}
