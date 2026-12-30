// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";

export type CredentialStore = (account: string, operation: "get" | "delete" | "set", value?: string) => Promise<string | null | undefined>;

const storeSchema = z.object({
  version: z.literal(1),
  accounts: z.record(z.string(), z.string()),
});

/**
 * Resolves the restricted-mode credential file path strictly inside the user's
 * config directory — never inside the working directory, repository, or next
 * to a model file.
 */
export function credentialsFilePath(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): string {
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && isAbsolute(xdg) && !xdg.includes("\0")) {
    return join(xdg, "mutinybim", "credentials.json");
  }
  const home = homedir();
  if (platform === "win32") {
    const base = env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA) && !env.LOCALAPPDATA.includes("\0")
      ? env.LOCALAPPDATA
      : join(home, "AppData", "Local");
    return join(base, "mutinybim", "credentials.json");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "mutinybim", "credentials.json");
  }
  return join(home, ".config", "mutinybim", "credentials.json");
}

function isPosix(platform: NodeJS.Platform): boolean {
  return platform !== "win32";
}

function readExistingStore(filePath: string, platform: NodeJS.Platform): Record<string, string> | null | undefined {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? null : undefined;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
  if (isPosix(platform) && (stat.mode & 0o077) !== 0) return undefined;
  try {
    const parsed = storeSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
    return { ...parsed.accounts };
  } catch {
    return undefined;
  }
}

function ensurePrivateDir(dir: string, platform: NodeJS.Platform): boolean {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    if (isPosix(platform)) {
      if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
      if ((lstatSync(dir).mode & 0o077) !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function writeStoreAtomically(filePath: string, accounts: Record<string, string>, platform: NodeJS.Platform): boolean {
  const dir = dirname(filePath);
  if (!ensurePrivateDir(dir, platform)) return false;
  try {
    const existing = lstatSync(filePath);
    if (existing.isSymbolicLink() || !existing.isFile()) return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
  }
  const tmp = join(dir, `.credentials.${randomBytes(12).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(tmp, flags, 0o600);
    const payload = JSON.stringify({ version: 1, accounts }, null, 2) + "\n";
    writeSync(fd, payload, 0, "utf8");
    closeSync(fd);
    fd = undefined;
    if (isPosix(platform)) chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    return true;
  } catch {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}

/**
 * Restricted-mode (0600 file, 0700 directory) credential store fallback in the
 * user's config directory for headless/container environments without an OS
 * keychain daemon. Refuses symlinks and group/world-accessible files.
 */
export function fileCredentialStore(filePath?: string, platform: NodeJS.Platform = process.platform): CredentialStore {
  return async (account, operation, value) => {
    const target = filePath ?? credentialsFilePath(process.env, platform);
    if (!isAbsolute(target) || target.includes("\0")) return undefined;
    const existing = readExistingStore(target, platform);
    if (operation === "get") {
      if (existing === undefined) return undefined;
      return existing ? (existing[account] ?? null) : null;
    }
    if (operation === "delete") {
      if (existing === null) return null;
      // A store we cannot read may contain other servers' logins or a newer format.
      if (existing === undefined) return undefined;
      if (!(account in existing)) return null;
      delete existing[account];
      if (Object.keys(existing).length === 0) {
        try {
          unlinkSync(target);
          return null;
        } catch (err) {
          return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? null : undefined;
        }
      }
      return writeStoreAtomically(target, existing, platform) ? null : undefined;
    }
    if (value === undefined || existing === undefined) return undefined;
    const next = existing ?? {};
    next[account] = value;
    return writeStoreAtomically(target, next, platform) ? null : undefined;
  };
}
