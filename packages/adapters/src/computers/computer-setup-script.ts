import type { AdapterContext, ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import { withAbort } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { sandboxKindCapabilities } from "./sandbox/sandbox-kind-capabilities.js";

const LAUNCH_TIMEOUT_MS = 15_000;
const LOG = "/tmp/rakazo-setup-script.log";

/**
 * Kills the last run and everything it left running, found by the variable they inherit. It must
 * run before a home is unmounted, or the script goes on writing to the local folder underneath.
 * The repeats catch processes started during the search.
 */
export const STOP_SETUP_SCRIPT =
  "for _ in 1 2 3; do kill -KILL $(grep -lsz '^RAKAZO_SETUP_SCRIPT=' /proc/[0-9]*/environ | cut -d/ -f3) 2>/dev/null || true; done";

const RUN = [
  `: >${LOG}`,
  // Past 1 MB the output is read and dropped, so a noisy script neither fills the disk nor stops.
  // Unbuffered, so the log can be followed while the script runs.
  `exec > >({ stdbuf -o0 head -c 1000000; exec cat >/dev/null; } >>${LOG}) 2>&1`,
  'timeout --kill-after=10s 30m bash -lc "$1"',
  "status=$?",
  `exec >>${LOG} 2>&1`,
  // The reader writes the last output first, unless a service the script left keeps it open.
  "timeout 5 tail --pid=$! -s 0.1 -f /dev/null",
  `[ -z "$(tail -c 1 ${LOG})" ] || echo`,
  'echo "Setup script ended with status $status"',
].join("\n");

// It opens no background-work marker, so it never keeps the computer awake.
const LAUNCH = [
  "cd /tmp",
  STOP_SETUP_SCRIPT,
  `[ -n "$2" ] || { rm -f ${LOG}; exit 0; }`,
  'RAKAZO_SETUP_SCRIPT=1 setsid bash -c "$1" rakazo-setup-script "$2" </dev/null >/dev/null 2>&1 &',
].join("\n");

/**
 * Starts the Space's setup script on a managed Linux computer without waiting for it to finish.
 * An empty script only stops the last run and removes its log.
 */
export async function launchSetupScript(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  script: string,
  context: AdapterContext,
): Promise<void> {
  const { runsOnUserMachine, nativeShell } = sandboxKindCapabilities(computer.kind);
  if (runsOnUserMachine || nativeShell) return;
  const signal = AbortSignal.timeout(LAUNCH_TIMEOUT_MS);
  const launch = async () => {
    for await (const event of sandbox.execute(
      computer,
      {
        argv: ["bash", "-c", LAUNCH, "rakazo-setup-script", RUN, script],
        timeoutMs: LAUNCH_TIMEOUT_MS,
        unsetEnv: ["DISPLAY"],
        outsideWorkspace: true,
      },
      { ...context, signal },
    )) {
      if (event.type === "exit" && event.code !== 0)
        throw new Error(`Setup script launch exited ${event.code}`);
    }
  };
  await bestEffort("launch the setup script", withAbort(launch(), signal));
}
