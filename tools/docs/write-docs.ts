/**
 * Writes the generated reference (docs/reference/), llms.txt and the counts
 * block in README.md (the rest of the README is written by hand).
 *   npm run docs          write them
 *   npm run docs:check    exit 1, naming the files, when they are stale
 * Files under docs/reference/ that the generator no longer makes are removed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { docFiles, REFERENCE_DIR, REPO_ROOT } from "./generate";

function onDisk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? onDisk(full) : [relative(REPO_ROOT, full)];
  });
}

/** A repository-relative path with forward slashes, as the generator names its files, whatever the platform's separator. */
const repoPath = (path: string): string => path.split("\\").join("/");

/** Text with LF line endings: a checkout with core.autocrlf (Windows) has CRLF on disk for what git stores as LF. */
const lf = (text: string): string => text.replace(/\r\n/g, "\n");

/**
 * Generated paths whose file is missing or differs from what the generator
 * makes (line endings aside), and files found on disk (any separator) that it
 * no longer makes. Both lists use forward slashes.
 */
export function staleOf(
  files: ReadonlyMap<string, string>,
  found: readonly string[],
  read: (path: string) => string | undefined,
): { changed: string[]; extra: string[] } {
  const changed = [...files].filter(([path, text]) => {
    const existing = read(path);
    return existing === undefined || lf(existing) !== text;
  }).map(([path]) => path);
  const extra = found.map(repoPath).filter((p) => !files.has(p));
  return { changed, extra };
}

/** Paths whose content differs from what the generator makes, and generated-dir files it no longer makes. */
export async function staleDocs(): Promise<{ readonly files: Map<string, string>; readonly changed: string[]; readonly extra: string[] }> {
  const files = await docFiles();
  const read = (path: string): string | undefined => {
    const full = join(REPO_ROOT, path);
    return existsSync(full) ? readFileSync(full, "utf8") : undefined;
  };
  return { files, ...staleOf(files, onDisk(join(REPO_ROOT, REFERENCE_DIR)), read) };
}

async function main(): Promise<void> {
  const check = process.argv.includes("--check");
  const { files, changed, extra } = await staleDocs();
  if (check) {
    if (changed.length || extra.length) {
      process.stderr.write(`The generated docs are stale. Run \`npm run docs\` and commit the result.\n${[...changed, ...extra].map((p) => `  ${p}`).join("\n")}\n`);
      process.exit(1);
    }
    process.stdout.write(`docs are current (${files.size} files)\n`);
    process.exit(0);
  }
  for (const path of changed) {
    const full = join(REPO_ROOT, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, files.get(path) ?? "");
  }
  for (const path of extra) rmSync(join(REPO_ROOT, path));
  process.stdout.write(`wrote ${changed.length} and removed ${extra.length} of ${files.size} generated files\n`);
  process.exit(0);
}

if (require.main === module) void main();
