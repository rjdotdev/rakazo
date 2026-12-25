import type {
  AdapterContext,
  HomeExportOptions,
  PortableFile,
  RemoteDiskMount,
  RemoteDiskProvider,
} from "@rakazo/adapter-kit";
import { SandboxFileTooLargeError } from "@rakazo/adapter-kit";
import { normalizeWorkspacePath } from "../computers/screens/computer-support.js";
import { shouldSkipPortableWorkspaceFile } from "./workspace-save-policy.js";

/** In-memory remote disks; `disks` is exposed so tests can look at what each one holds. */
export class MemoryRemoteDiskProvider implements RemoteDiskProvider {
  readonly disks = new Map<
    string,
    {
      files: Map<string, { content: Uint8Array; executable?: boolean }>;
      tokens: Set<string>;
      createdAt?: Date;
    }
  >();
  readonly revoked: Array<{ diskId: string; tokenId: string }> = [];
  readonly deleted: string[] = [];
  failNextRevoke = false;
  private seq = 0;

  describe() {
    return {
      id: "archil",
      contractVersion: "1" as const,
      adapterVersion: "0.1.0",
      capabilities: { readStoppedFiles: true, crossProviderMount: true },
    };
  }

  async createDisk() {
    this.seq += 1;
    const diskId = `dsk-${this.seq}`;
    this.disks.set(diskId, { files: new Map(), tokens: new Set(), createdAt: new Date() });
    return { diskId };
  }

  async issueMount(diskId: string, request: { sessionId: string }): Promise<RemoteDiskMount> {
    const disk = this.disks.get(diskId);
    if (!disk) throw new Error("disk missing");
    const tokenId = `tok-${request.sessionId}-${disk.tokens.size + 1}`;
    disk.tokens.add(tokenId);
    return {
      diskId,
      tokenId,
      env: { ARCHIL_MOUNT_TOKEN: `secret-${tokenId}` },
      mountScript: "mount-stub",
      unmountScript: "unmount-stub",
    };
  }

  preflightScript() {
    return "preflight-stub";
  }

  checkMountedScript() {
    return "check-mounted-stub";
  }

  unmountScript() {
    return "unmount-stub";
  }

  async revokeMount(diskId: string, tokenId: string) {
    if (this.failNextRevoke) {
      this.failNextRevoke = false;
      throw new Error("transient revoke failure");
    }
    this.disks.get(diskId)?.tokens.delete(tokenId);
    this.revoked.push({ diskId, tokenId });
  }

  async deleteDisk(diskId: string) {
    this.disks.delete(diskId);
    this.deleted.push(diskId);
  }

  async listFiles(diskId: string, directory: string) {
    const disk = this.disks.get(diskId);
    if (!disk) return [];
    const normalized = normalizeWorkspacePath(directory);
    const prefix = normalized ? `${normalized}/` : "";
    const entries = new Map<string, { path: string; kind: "file" | "dir"; size: number }>();
    for (const [key, entry] of disk.files.entries()) {
      if (prefix && !key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (rest.includes("/")) {
        const dir = `${prefix}${rest.split("/")[0]}`;
        entries.set(dir, { path: dir, kind: "dir", size: 0 });
      } else {
        entries.set(key, { path: key, kind: "file", size: entry.content.byteLength });
      }
    }
    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async listAllFilePaths(diskId: string, prefix: string) {
    const disk = this.disks.get(diskId);
    if (!disk) return [];
    const normalized = normalizeWorkspacePath(prefix);
    const clean = normalized ? `${normalized}/` : "";
    return [...disk.files.keys()].filter((key) => !clean || key.startsWith(clean));
  }

  async readFile(
    diskId: string,
    filePath: string,
    _context: AdapterContext,
    options?: { maxBytes?: number },
  ) {
    const key = normalizeWorkspacePath(filePath);
    const entry = key ? this.disks.get(diskId)?.files.get(key) : undefined;
    if (!entry) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    if (options?.maxBytes !== undefined && entry.content.byteLength > options.maxBytes) {
      throw new SandboxFileTooLargeError(options.maxBytes);
    }
    return entry.content;
  }

  async writeFile(diskId: string, file: PortableFile) {
    const key = normalizeWorkspacePath(file.path);
    if (!key) throw new Error("invalid path");
    this.disks
      .get(diskId)
      ?.files.set(key, { content: new Uint8Array(file.content), executable: file.executable });
  }

  async deleteFiles(diskId: string, paths: readonly string[]) {
    const disk = this.disks.get(diskId);
    if (!disk) return;
    for (const entry of paths) disk.files.delete(entry);
  }

  async *exportFiles(diskId: string, _context: AdapterContext, options?: HomeExportOptions) {
    const disk = this.disks.get(diskId);
    if (!disk) return;
    const dir = options?.directory ? normalizeWorkspacePath(options.directory) : "";
    const prefix = dir ? `${dir}/` : "";
    for (const [key, entry] of disk.files.entries()) {
      if (shouldSkipPortableWorkspaceFile(key)) continue;
      if (prefix && !key.startsWith(prefix)) continue;
      const relative = prefix ? key.slice(prefix.length) : key;
      if (!relative) continue;
      if (options?.skipHidden && relative.split("/")[0]?.startsWith(".")) continue;
      yield { path: relative, content: entry.content, executable: entry.executable };
    }
  }

  async *listOwnedDiskIds() {
    for (const [diskId, entry] of this.disks.entries()) {
      yield { diskId, createdAt: entry.createdAt };
    }
  }
}
