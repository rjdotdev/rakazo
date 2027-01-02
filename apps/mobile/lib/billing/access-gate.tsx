import { useLingui } from "@lingui/react/macro";
import { isServerUnreachable, isTimeoutError } from "@rakazo/core";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { StyleSheet, Text, View } from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { UnavailableState } from "../../components/ui/unavailable-state";
import { currentApiBase, selectedSpaceId, subscribeSpaceSelection } from "../api/api";
import { displaySavedServer, usesCustomApiBase } from "../api/endpoint";
import { currentSessionAccount } from "../api/server-sessions";
import {
  currentReadySessionGeneration,
  currentSessionGeneration,
  settledSessionSnapshot,
  subscribeSessionGeneration,
} from "../api/session";
import { loadFailureKind } from "../api/user-error";
import { explicitSignInRoute } from "../auth/auth-routing";
import { hasSignedInBefore } from "../auth/returning-user";
import { localCacheDb } from "../cache/local-db";
import { getSettledStartupSession } from "../inbox/startup-session";
import { native, useThemedStyles } from "../native/native";
import { useAppForeground } from "../platform/app-foreground";
import { reportMobileError } from "../platform/monitoring";
import { formRead, queryClient, rpcQuery } from "../query/query";
import type { BillingCheck, SessionCheck } from "./access-state";
import { resolveAccessState } from "./access-state";
import { forgetReferrals, rememberReferral } from "./referral";

// Split the usual eight-second RPC budget across two attempts on a lost connection.
const accessRequest = { timeoutMs: 4_000 };
const accessRetry = {
  retry: (failures: number, error: Error) => failures === 0 && isServerUnreachable(error),
  retryDelay: 250,
};

const KIND_ACCESS_ALLOWED = "access-allowed";
const ACCESS_CACHE_BUDGET = { totalBytes: 64 * 1024, maxCount: 64 } as const;

function accessCacheKey(userId: string, spaceId: string | null): string {
  return JSON.stringify([userId, spaceId ?? ""]);
}

function hasCachedAccessAllowed(
  apiBase: string,
  userId: string | undefined,
  spaceId: string | null,
): boolean {
  if (!userId || !localCacheDb.isAvailable()) return false;
  return (
    localCacheDb.get(apiBase, KIND_ACCESS_ALLOWED, accessCacheKey(userId, spaceId))?.payload === "1"
  );
}

function rememberAccessAllowed(
  apiBase: string,
  userId: string | undefined,
  spaceId: string | null,
  generation: number,
): void {
  if (!userId || !localCacheDb.isAvailable()) return;
  localCacheDb.set({
    scope: apiBase,
    kind: KIND_ACCESS_ALLOWED,
    cacheKey: accessCacheKey(userId, spaceId),
    payload: "1",
    byteSize: 1,
    budget: ACCESS_CACHE_BUDGET,
    guard: () => currentSessionGeneration() === generation,
  });
}

function forgetAccessAllowed(
  apiBase: string,
  userId: string | undefined,
  spaceId: string | null,
): void {
  if (!userId) return;
  localCacheDb.remove(apiBase, KIND_ACCESS_ALLOWED, accessCacheKey(userId, spaceId));
}

/** Clears cached access approvals on sign-out so a signed-out device never paints optimistically. */
export function clearCachedAccessAllowed(): void {
  localCacheDb.clearKinds([KIND_ACCESS_ALLOWED]);
}

/** Clears cached access approvals for a removed server. */
export function forgetServerAccessAllowed(apiBase: string): void {
  localCacheDb.removeByScope(apiBase, KIND_ACCESS_ALLOWED);
}

/** A refetch puts a failed read without data back to pending; keep showing why it failed. */
function useHeldError(
  query: { data: unknown; error: Error | null; errorUpdateCount: number },
  queryKey: readonly unknown[],
) {
  const key = queryKey.join("\n");
  const [held, setHeld] = useState<{ key: string; error: Error }>();
  if (query.error && (held?.error !== query.error || held.key !== key))
    setHeld({ key, error: query.error });
  if (query.error || query.data !== undefined || !query.errorUpdateCount) return query.error;
  return held?.key === key ? held.error : null;
}

export function useAppAccess() {
  const generation = useSyncExternalStore(subscribeSessionGeneration, currentSessionGeneration);
  // A session reads as signed out until its token is saved. Asking again once it is ready keeps
  // that answer from sending a signed-in user back to sign-in, which returns them here.
  const ready = useSyncExternalStore(subscribeSessionGeneration, currentReadySessionGeneration);
  const space = useSyncExternalStore(subscribeSpaceSelection, selectedSpaceId);
  const apiBase = currentApiBase();
  const cachedUserId = currentSessionAccount(apiBase)?.userId ?? getSettledStartupSession()?.userId;
  const optimisticAllowed =
    generation === ready && hasCachedAccessAllowed(apiBase, cachedUserId, space);
  const foreground = useAppForeground();
  const me = rpcQuery("me", undefined, undefined, accessRequest);
  const sessionKey = [...me.queryKey, "access", ready];
  const session = useQuery(
    {
      queryKey: sessionKey,
      gcTime: 0,
      ...accessRetry,
      queryFn: async (context) => {
        const token = await settledSessionSnapshot();
        if (!token.ok) throw new Error("Session unavailable");
        if (!token.value) return (await hasSignedInBefore()) ? "sign-in" : "sign-up";
        try {
          const profile = await me.queryFn(context);
          // Share the live `me` payload with Inbox, Thread, and Settings so they skip a duplicate RPC.
          queryClient.setQueryData(me.queryKey, profile);
          return profile.billingEnabled ? "billing" : "self-hosted";
        } catch (error) {
          // Replace any prior approval so an offline retry cannot undo a rejection.
          if (isServerUnreachable(error)) throw error;
          return { error };
        }
      },
    },
    queryClient,
  );
  // Share the paywall's live read so a confirmed purchase unlocks the original route.
  const billingRead = formRead(rpcQuery("billing/status", undefined, undefined, accessRequest));
  const billing = useQuery(
    {
      ...billingRead,
      ...accessRetry,
      enabled: session.data === "billing",
    },
    queryClient,
  );
  const { refetch } = billing;
  const { refetch: refetchSession } = session;
  const wasForeground = useRef(foreground);
  useEffect(() => {
    if (foreground && session.data === "billing") void refetch({ cancelRefetch: false });
  }, [foreground, session.data, refetch, space]);
  useEffect(() => {
    const resumed = !wasForeground.current && foreground;
    wasForeground.current = foreground;
    if (resumed && session.error && isServerUnreachable(session.error))
      void refetchSession({ cancelRefetch: false });
  }, [foreground, session.error, refetchSession]);
  useEffect(() => {
    if (session.data === "self-hosted") forgetReferrals();
    if (session.data === "billing" && billing.data) rememberReferral(space, billing.data.referral);
  }, [space, session.data, billing.data]);
  const sessionError = useHeldError(session, sessionKey);
  const billingError = useHeldError(billing, billingRead.queryKey);
  const sessionCheck: SessionCheck =
    typeof session.data === "object"
      ? { status: "rejected", error: session.data.error }
      : sessionError && (!session.data || !isServerUnreachable(sessionError))
        ? isServerUnreachable(sessionError)
          ? { status: "unreachable", error: sessionError }
          : { status: "failed", error: sessionError }
        : session.data
          ? { status: session.data }
          : { status: "pending" };
  const billingCheck: BillingCheck =
    billing.data !== undefined
      ? {
          status: billing.data.access || billing.data.funding === undefined ? "allowed" : "blocked",
        }
      : billingError
        ? isServerUnreachable(billingError)
          ? { status: "unreachable", error: billingError }
          : { status: "failed", error: billingError }
        : { status: "pending" };
  const decision = resolveAccessState(sessionCheck, billingCheck, optimisticAllowed);
  const failed = decision.state === "error" ? decision.failed : null;
  const error = decision.state === "error" ? decision.error : null;
  useEffect(() => {
    if (failed)
      reportMobileError(
        new Error(`Access check failed: ${failed} (${loadFailureKind(error)})`),
        "mobile.startup",
      );
  }, [failed, error]);
  const verifiedUserId =
    (queryClient.getQueryData(me.queryKey) as { userId?: string } | undefined)?.userId ??
    cachedUserId;
  useEffect(() => {
    if (!verifiedUserId) return;
    if (decision.cache === "remember") {
      rememberAccessAllowed(apiBase, verifiedUserId, space, generation);
    } else if (decision.cache === "forget") {
      forgetAccessAllowed(apiBase, verifiedUserId, space);
    }
  }, [apiBase, decision.cache, generation, space, verifiedUserId]);
  const busy = (failed === "session" ? session : billing).isFetching;
  const retry = failed === "session" ? session.refetch : billing.refetch;
  return useMemo(() => {
    if (decision.state === "error")
      return {
        state: "error",
        failed: decision.failed,
        error: decision.error,
        busy,
        retry,
      } as const;
    return { state: decision.state } as const;
  }, [decision.state, failed, error, busy, retry]);
}

export const AppAccess = createContext<ReturnType<typeof useAppAccess>>({ state: "loading" });

/** The startup check failed: say why, and offer a retry and, on a custom server, another one. */
function AccessError({
  failed,
  error,
  busy,
  retry,
}: {
  failed: "session" | "billing";
  error: unknown;
  busy: boolean;
  retry: () => unknown;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const server = currentApiBase();
  const custom = usesCustomApiBase(server);
  const kind = loadFailureKind(error);
  const offline = kind === "offline";
  const sessionExpired = kind === "session";
  const title = offline
    ? t`Could not reach the server`
    : sessionExpired
      ? t`Your session expired`
      : failed === "session"
        ? t`Could not load access`
        : t`Could not load billing`;
  const detail = [
    custom && offline && displaySavedServer(server),
    isTimeoutError(error) && t`Request timed out`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <UnavailableState kind={kind} title={title} detail={detail}>
      {offline ? (
        // A blank line while idle keeps the buttons still when an attempt starts or ends.
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {busy ? t`Reconnecting…` : " "}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {sessionExpired ? (
          <NativeActionButton
            label={t`Sign in`}
            fill={false}
            onPress={() => router.replace(explicitSignInRoute)}
          />
        ) : (
          <NativeActionButton
            label={t`Try again`}
            disabled={busy}
            fill={false}
            onPress={() => void retry()}
          />
        )}
        {custom ? (
          <NativeActionButton
            label={t`Change server`}
            prominence="secondary"
            onPress={() => router.push("/server")}
          />
        ) : null}
      </View>
    </UnavailableState>
  );
}

export function AccessGate({ children, route }: { children: ReactNode; route: string }) {
  const access = useContext(AppAccess);
  const { t } = useLingui();
  const router = useRouter();
  const exempt = [
    "sign-in",
    "server",
    "pair",
    "invite",
    "paywall",
    "(settings)",
    "new-organization",
  ].includes(route);
  useFocusEffect(
    useCallback(() => {
      if (exempt) return;
      if (access.state === "blocked") router.push("/paywall");
      if (access.state === "sign-in") router.replace(explicitSignInRoute);
      if (access.state === "sign-up") router.replace("/sign-in");
    }, [access.state, exempt, router]),
  );
  if (exempt || access.state === "allowed") return children;
  if (access.state === "error")
    return (
      <AccessError
        failed={access.failed}
        error={access.error}
        busy={access.busy}
        retry={access.retry}
      />
    );
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <LoadingIndicator accessibilityLabel={t`Loading…`} />
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    status: {
      color: native.secondaryLabel,
      fontSize: 15,
      lineHeight: 20,
      textAlign: "center",
    },
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      gap: 12,
      marginTop: 8,
    },
  });
}
