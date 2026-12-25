import type { AdapterContext, ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import { deadlineSignal, withAbort } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { sandboxKindCapabilities } from "./sandbox/sandbox-kind-capabilities.js";

const LAUNCH_TIMEOUT_MS = 15_000;
const LOG = "/tmp/rakazo-setup-script.log";
const LOCK = "/tmp/rakazo-setup-script.lock";

const RUN = [
  `: >${LOG}`,
  // Past 1 MB the output is read and dropped, so a noisy script neither fills the disk nor stops.
  'timeout --kill-after=10s 30m bash -lc "$1" ' +
    `> >(trap "" TERM; { head -c 1000000; exec cat >/dev/null; } >>${LOG}) 2>&1`,
  `echo "Setup script ended with status $?" >>${LOG}`,
].join("\n");

// It opens no background-work marker, so it never keeps the computer awake. A start while the last
// run is still going leaves that run alone; -o keeps services the script starts from holding the lock.
const LAUNCH = [
  "cd /tmp",
  `setsid flock -n -o ${LOCK} bash -c "$1" rakazo-setup-script "$2" </dev/null >/dev/null 2>&1 &`,
].join("\n");

/** Starts the Space's setup script on a managed Linux computer without waiting for it to finish. */
export async function launchSetupScript(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  script: string,
  context: AdapterContext,
): Promise<void> {
  const { runsOnUserMachine, nativeShell } = sandboxKindCapabilities(computer.kind);
  if (runsOnUserMachine || nativeShell) return;
  const signal = deadlineSignal(LAUNCH_TIMEOUT_MS, context.signal);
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
  await bestEffort("launch the setup script", withAbort(launch(), signal), context.signal);
}
