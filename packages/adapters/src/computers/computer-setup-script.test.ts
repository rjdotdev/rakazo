import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  AdapterContext,
  CommandRequest,
  ComputerRef,
  SandboxProvider,
} from "@rakazo/adapter-kit";
import { expect, it, vi } from "vitest";
import { launchSetupScript, STOP_SETUP_SCRIPT } from "./computer-setup-script.js";

async function run([command, ...args]: string[]) {
  const child = spawn(command!, args, { stdio: "ignore" });
  const [code] = await once(child, "exit");
  return code as number;
}

const sandbox = {
  async *execute(_computer: ComputerRef, request: CommandRequest) {
    yield { type: "exit" as const, code: await run(request.argv) };
  },
} as unknown as SandboxProvider;

it.runIf(process.platform === "linux")(
  "replaces the last run and stops everything it left writing",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "setup-script-"));
    const read = (name: string) => readFile(path.join(dir, name), "utf8").catch(() => "");
    const launch = (script: string) =>
      launchSetupScript(sandbox, { kind: "docker" } as ComputerRef, `cd ${dir}; ${script}`, {
        signal: new AbortController().signal,
      } as AdapterContext);
    const write = (name: string) => `while :; do echo x >> ${name}; sleep 0.02; done`;
    try {
      await launch(`setsid bash -c '${write("left")}' & trap '' TERM; ${write("slow")}`);
      await vi.waitFor(async () =>
        expect((await read("left")) && (await read("slow"))).toBeTruthy(),
      );

      await launch(`${write("again")}`);
      const stopped = [await read("left"), await read("slow")];
      await vi.waitFor(async () => expect(await read("again")).toBeTruthy());
      expect([await read("left"), await read("slow")]).toEqual(stopped);

      expect(await run(["bash", "-eu", "-c", STOP_SETUP_SCRIPT])).toBe(0);
      const last = await read("again");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await read("again")).toBe(last);
    } finally {
      await run(["bash", "-c", STOP_SETUP_SCRIPT]);
      await rm(dir, { recursive: true, force: true });
    }
  },
);
