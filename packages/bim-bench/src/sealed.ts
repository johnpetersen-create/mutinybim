import { realpathSync } from "node:fs";
import path from "node:path";

/**
 * A sealed request set: one kept outside this repository (a private
 * holdout). This keeps artifacts out of Git without isolating the agent. The runner records only its
 * hash, its size and a label, and refuses to write a run of it into a folder
 * inside the checkout, where its text could be committed or read. Pure: the
 * caller finds the roots and reads the files.
 */

/** Whether `child` is `parent` or inside it. Case-insensitive on Windows, as its paths are. */
export function isInside(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === "win32" ? path.win32 : path.posix;
  const fold = (x: string) => (platform === "win32" ? p.resolve(x).toLowerCase() : p.resolve(x));
  const rel = p.relative(fold(parent), fold(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/** Resolve any existing parent, even if the run folder has not been made yet. */
export function physicalPath(file: string): string {
  const absolute = path.resolve(file);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    const parent = path.dirname(absolute);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === absolute) throw error;
    return path.join(physicalPath(parent), path.basename(absolute));
  }
}

/** What the manifest says about the request set. An external set has no file name, only its hash, size and label. */
export type RequestSetRecord =
  | { readonly external: false; readonly file: string; readonly sha256: string; readonly count: number }
  | { readonly external: true; readonly file: null; readonly label: string; readonly sha256: string; readonly count: number };

export const DEFAULT_EXTERNAL_LABEL = "external request set";

/**
 * The manifest's record of a request set. A file inside `repoRoot` is named
 * by its path in the repository; any other is external and named only by
 * `label`, so a run folder never says where a private set lives.
 */
export function requestSetRecord(options: { readonly file: string; readonly repoRoot: string; readonly sha256: string; readonly count: number; readonly label: string | null }): RequestSetRecord {
  if (isInside(options.file, options.repoRoot)) {
    return { external: false, file: path.relative(options.repoRoot, options.file).split(path.sep).join("/"), sha256: options.sha256, count: options.count };
  }
  return { external: true, file: null, label: options.label ?? DEFAULT_EXTERNAL_LABEL, sha256: options.sha256, count: options.count };
}

/**
 * Why this run can't be written where it was asked, in words; null when it
 * can. A run folder holds every request's text (the trace, the summary, the
 * agent's request file, the reader) and every check, so a run of an external
 * set must not land inside a checkout of this repository. `roots` are the
 * checkout and, for a git worktree, the main checkout it belongs to.
 */
export function sealedRunProblem(options: { readonly external: boolean; readonly folder: string; readonly roots: readonly string[]; readonly what: string }): string | null {
  if (!options.external) return null;
  const root = options.roots.find((r) => r !== "" && isInside(options.folder, r));
  if (!root) return null;
  return (
    `The request set is outside the repository, so ${options.what} would copy its requests into ${options.folder}, which is inside the checkout at ${root}. ` +
    "Put it outside the checkout with --out <folder>, for example a folder next to the request set."
  );
}
