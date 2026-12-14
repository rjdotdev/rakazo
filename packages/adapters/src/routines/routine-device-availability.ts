import { routineJobKey } from "@rakazo/adapter-kit";
import { APP_USAGE_TODAY } from "@rakazo/contracts";
import { bestEffort, getLogger } from "@rakazo/logging";
import { grantedPhones, listPhones } from "../devices/registry/paired-phones.js";
import { PHONE_APP_USAGE_TOOL } from "../devices/tools/phone-app-usage.tool-definition.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { parseRoutineWatch, postRoutineWatchMessage } from "./routine-watch.js";

type UnavailableRoutineDevice =
  | { kind: "computer"; reason: "unpaired" | "offline"; deviceName?: string; platform?: string }
  | { kind: "phone"; reason: "unpaired" | "permission_missing"; deviceName?: string };

const PHONE_APP_PATTERNS: readonly RegExp[] = [
  /\bphone_app_usage\b/i,
  /\b(?:phone|mobile|android)\s+(?:app\s+usage|screen\s*time)\b/i,
  /\bscreen\s*time\s+(?:on\s+(?:my|the)\s+)?(?:phone|android|mobile)\b/i,
  /\b(?:check|report|summarize|track|read)\s+(?:my\s+)?(?:phone|mobile|android)\s+(?:usage|screen\s*time|app\s+usage)\b/i,
  /\bpaired\s+(?:phone|android)\b/i,
];

/** Whether a routine explicitly depends on a paired phone capability (such as phone app usage). */
export function routineRequiresPhoneApp(routine: { prompt: string; watch?: unknown }): boolean {
  const watch = parseRoutineWatch(routine.watch);
  if (watch?.kind === "tool" && watch.tool === PHONE_APP_USAGE_TOOL) return true;
  const prompt = routine.prompt.trim();
  if (!prompt) return false;
  return PHONE_APP_PATTERNS.some((pattern) => pattern.test(prompt));
}

function computerNoun(platform: string | undefined): string {
  const normalized = platform?.trim().toLowerCase();
  return normalized === "darwin" || normalized === "macos" ? "Mac" : "paired computer";
}

/** Clear chat explanation posted when a routine pauses because its required device is unavailable. */
export function formatUnavailableDevicePauseMessage(
  routineName: string,
  device: UnavailableRoutineDevice,
): string {
  if (device.kind === "computer") {
    if (device.reason === "unpaired") {
      return `I paused the **${routineName}** routine because it uses your paired computer, and no computer is paired. Pair your computer in Settings (or turn off "Use my computer"), then turn the routine back on.`;
    }
    const noun = computerNoun(device.platform);
    const named = device.deviceName?.trim() ? ` (${device.deviceName.trim()})` : "";
    return `I paused the **${routineName}** routine because your ${noun}${named} is offline. Open Rakazo on your ${noun} to reconnect it, then turn the routine back on.`;
  }
  if (device.reason === "permission_missing") {
    const named = device.deviceName?.trim() ? ` (${device.deviceName.trim()})` : "";
    return `I paused the **${routineName}** routine because app usage access is turned off on your paired phone${named}. Enable app usage access in the Rakazo mobile app, then turn the routine back on.`;
  }
  return `I paused the **${routineName}** routine because it needs your paired phone app, and no phone is paired. Sign in to the Rakazo mobile app and enable app usage access, then turn the routine back on.`;
}

/**
 * Checks whether the paired computer or paired phone app a routine relies on is currently
 * available. Returns null when all required devices are ready (or none are required).
 */
export async function checkRoutineDeviceAvailability(
  deps: Pick<ExecutorDeps, "prisma" | "userDevices">,
  routine: {
    userId: string;
    prompt: string;
    watch: unknown;
    computerPromptHash: string | null;
  },
): Promise<UnavailableRoutineDevice | null> {
  if (routine.computerPromptHash) {
    if (!deps.userDevices) {
      return { kind: "computer", reason: "unpaired" };
    }
    const computers = await bestEffort(
      "list paired computers for routine wakeup",
      deps.userDevices.list(routine.userId),
    );
    if (computers) {
      if (computers.length === 0) {
        return { kind: "computer", reason: "unpaired" };
      }
      if (!computers.some((computer) => computer.connected)) {
        const primary = computers[0];
        return {
          kind: "computer",
          reason: "offline",
          ...(primary?.name ? { deviceName: primary.name } : {}),
          ...(primary?.platform ? { platform: primary.platform } : {}),
        };
      }
    }
  }

  if (routineRequiresPhoneApp(routine) && typeof deps.prisma.userDevice?.findMany === "function") {
    const granted = await bestEffort(
      "list granted phones for routine wakeup",
      grantedPhones(deps.prisma, routine.userId, APP_USAGE_TODAY),
    );
    if (granted && granted.length === 0) {
      const paired = await bestEffort(
        "list paired phones for routine wakeup",
        listPhones(deps.prisma, routine.userId),
      );
      if (paired && paired.length > 0) {
        return {
          kind: "phone",
          reason: "permission_missing",
          ...(paired[0]?.name ? { deviceName: paired[0].name } : {}),
        };
      }
      return { kind: "phone", reason: "unpaired" };
    }
  }

  return null;
}

/**
 * Pauses a scheduled routine atomically when its required paired computer or phone app is
 * unavailable and posts a clear explanation in the routine's home chat instead of burning a run.
 */
export async function pauseRoutineForUnavailableDevice(
  deps: Pick<ExecutorDeps, "prisma" | "events" | "jobs">,
  routine: {
    id: string;
    spaceId: string;
    botId: string;
    userId: string;
    name: string;
  },
  threadId: string,
  scheduledAt: Date,
  device: UnavailableRoutineDevice,
  now = new Date(),
): Promise<boolean> {
  const paused = await deps.prisma.routine.updateMany({
    where: {
      id: routine.id,
      userId: routine.userId,
      active: true,
      nextRunAt: scheduledAt,
    },
    data: {
      active: false,
      nextRunAt: null,
      failurePausedAt: now,
      failurePaused: true,
    },
  });
  if (paused.count !== 1) return false;
  getLogger().warn("routine.paused_device_unavailable", {
    "routine.id": routine.id,
    "space.id": routine.spaceId,
    "bot.id": routine.botId,
    "device.kind": device.kind,
    "device.reason": device.reason,
  });
  await bestEffort("cancel paused routine wakeup", deps.jobs.cancel(routineJobKey(routine.id)));
  await bestEffort(
    "publish routine device pause change",
    deps.events.publishSpaceChange?.(routine.spaceId, "routines"),
  );
  await postRoutineWatchMessage(deps, {
    spaceId: routine.spaceId,
    threadId,
    botId: routine.botId,
    role: "bot",
    text: formatUnavailableDevicePauseMessage(routine.name, device),
  });
  return true;
}
