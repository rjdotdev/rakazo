import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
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

const LOG = "/tmp/rakazo-setup-script.log";
const context = { signal: new AbortController().signal } as AdapterContext;
const start = (script: string) =>
  launchSetupScript(sandbox, { kind: "docker" } as ComputerRef, script, context);
const running = () =>
  spawnSync("bash", ["-c", "grep -lsz '^RAKAZO_SETUP_SCRIPT=' /proc/[0-9]*/environ"], {
    encoding: "utf8",
  }).stdout;

it.runIf(process.platform === "linux")(
  "keeps the first 1 MB of output while a noisy script finishes, then its exit status",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "setup-script-"));
    const status = (code: number) => `Setup script ended with status ${code}\n`;
    const ended = (code: number) =>
      vi.waitFor(async () => expect(await readFile(LOG, "utf8")).toContain(status(code)), 10_000);
    try {
      await start(`head -c 3000000 /dev/zero | tr '\\0' x; echo done > ${dir}/done; exit 3`);
      await ended(3);
      expect(await readFile(path.join(dir, "done"), "utf8")).toBe("done\n");
      expect((await stat(LOG)).size).toBe(1_000_000 + `\n${status(3)}`.length);

      // The alarm its time limit raises, without waiting for it.
      await start("kill -ALRM $PPID; sleep 60");
      await ended(124);
    } finally {
      await run(["bash", "-c", STOP_SETUP_SCRIPT]);
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "logs output as it comes, and its exit status last even when a service stays running",
  async () => {
    const log = () => readFile(LOG, "utf8");
    try {
      await start("echo first; sleep 3; seq 2000; printf end; (sleep 60 &); exit 4");
      await vi.waitFor(async () => expect(await log()).toBe("first\n"), 2_000);
      await vi.waitFor(async () => expect(await log()).toContain("ended with"), 15_000);
      expect((await log()).split("\n").slice(-3)).toEqual([
        "end",
        "Setup script ended with status 4",
        "",
      ]);
    } finally {
      await run(["bash", "-c", STOP_SETUP_SCRIPT]);
    }
  },
  30_000,
);

it.runIf(process.platform === "linux")(
  "replaces the last run and stops everything it left writing",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "setup-script-"));
    const read = (name: string) => readFile(path.join(dir, name), "utf8").catch(() => "");
    const launch = (script: string) => start(`cd ${dir}; ${script}`);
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
      // Nothing is left, the reader of its output included.
      expect(running()).toBe("");
    } finally {
      await run(["bash", "-c", STOP_SETUP_SCRIPT]);
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "stops the last run and leaves no log once the script is cleared",
  async () => {
    try {
      await start("echo ran; sleep 60");
      await vi.waitFor(async () => expect(await readFile(LOG, "utf8")).toBe("ran\n"));
      expect(running()).not.toBe("");
      await start("");
      expect(running()).toBe("");
      await expect(stat(LOG)).rejects.toThrow("ENOENT");
    } finally {
      await run(["bash", "-c", STOP_SETUP_SCRIPT]);
    }
  },
);
