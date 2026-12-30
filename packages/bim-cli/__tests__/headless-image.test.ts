/**
 * @jest-environment node
 *
 * Headless distribution image contract (#2270): `packages/bim-cli/Dockerfile`
 * bundles the `mutiny` CLI, kernel, first-party trade add-ons, script kit &
 * runner, and core MCP server with no editor or browser UI dependencies,
 * running as a non-root user on a digest-pinned base image.
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const DOCKERFILE = path.join(ROOT, "packages/bim-cli/Dockerfile");
const ENTRYPOINT = path.join(ROOT, "packages/bim-cli/docker-entrypoint.sh");
const STAGE_SCRIPT = path.join(ROOT, "packages/bim-cli/docker-stage.mjs");
const AUTHORITY_DOCKERFILE = path.join(ROOT, "services/bim-authority/Dockerfile");
const CI_YML = path.join(ROOT, ".github/workflows/ci.yml");
const RELEASE_YML = path.join(ROOT, ".github/workflows/release.yml");

const dockerfile = fs.readFileSync(DOCKERFILE, "utf8");
const entrypoint = fs.readFileSync(ENTRYPOINT, "utf8");
const stageScript = fs.readFileSync(STAGE_SCRIPT, "utf8");

function parseStringArrayExport(source: string, name: string): string[] {
  const match = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\];`).exec(source);
  if (!match?.[1]) throw new Error(`Could not parse ${name} from docker-stage.mjs`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
}

function parsePartialFilesExport(source: string): Record<string, string[]> {
  const match = /export const HEADLESS_PARTIAL_FILES = \{([\s\S]*?)\n\};/.exec(source);
  if (!match?.[1]) throw new Error("Could not parse HEADLESS_PARTIAL_FILES from docker-stage.mjs");
  const result: Record<string, string[]> = {};
  for (const entry of match[1].matchAll(/"([^"]+)": \[([\s\S]*?)\]/g)) {
    const pkg = entry[1];
    const body = entry[2];
    if (pkg && body) result[pkg] = [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
  }
  return result;
}

const headlessPackages = parseStringArrayExport(stageScript, "HEADLESS_PACKAGES");
const headlessRuntimeDeps = parseStringArrayExport(stageScript, "HEADLESS_RUNTIME_DEPS");
const headlessPartialFiles = parsePartialFilesExport(stageScript);

const folders = new Map<string, string>();
for (const dir of fs.readdirSync(path.join(ROOT, "packages"))) {
  const pkg = path.join(ROOT, "packages", dir, "package.json");
  if (fs.existsSync(pkg)) folders.set(String(JSON.parse(fs.readFileSync(pkg, "utf8")).name), dir);
}

const SKIP_DIRS = new Set(["__tests__", "testing", "node_modules", "dist", "demo"]);

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return [];
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(abs);
    return /\.(?:m?[jt]sx?|cjs)$/.test(entry.name) && !/\.(?:test|spec)\.[jt]sx?$/.test(entry.name) ? [abs] : [];
  });
}

/** Package folders reachable from the headless entry packages via value or dynamic imports. */
function reachedPackages(): string[] {
  const reached = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [
    path.join(ROOT, "packages/bim-cli/src"),
    path.join(ROOT, "packages/bim-cli/bin"),
    path.join(ROOT, "packages/bim-mcp/src"),
    path.join(ROOT, "packages/bim-mcp/bin"),
    path.join(ROOT, "packages/bim-script/src"),
    path.join(ROOT, "packages/bim-script-runner/src"),
    path.join(ROOT, "packages/bim-first-party/src"),
  ];
  const partialSet = new Set(Object.keys(headlessPartialFiles));
  while (queue.length > 0) {
    const dir = queue.pop();
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const file of sourceFiles(dir)) {
      const source = fs.readFileSync(file, "utf8").replace(/(^|\n)\s*(import|export) type [^;]*;/g, "$1");
      for (const m of source.matchAll(/(?:from|import\()\s*["'](@permitzip\/[\w-]+)/g)) {
        const pkgName = m[1];
        const folder = pkgName ? folders.get(pkgName) : undefined;
        if (folder && !reached.has(folder)) {
          reached.add(folder);
          if (!partialSet.has(folder)) queue.push(path.join(ROOT, "packages", folder, "src"));
        }
      }
    }
  }
  return [...reached].sort();
}

describe("mutinybim-headless container image", () => {
  it("pins every FROM base image by digest matching services/bim-authority", () => {
    const fromLines = dockerfile.match(/^FROM .*/gm) ?? [];
    expect(fromLines.length).toBeGreaterThanOrEqual(2);
    const authorityBase = fs.readFileSync(AUTHORITY_DOCKERFILE, "utf8").match(/^FROM (\S+)/m)?.[1];
    expect(authorityBase).toBeTruthy();
    for (const line of fromLines) {
      expect(line).toMatch(/^FROM public\.ecr\.aws\/docker\/library\/node:\S+@sha256:[0-9a-f]{64}( AS \w+)?$/);
      expect(line).toContain(authorityBase ?? "");
    }
  });

  it("runs as a non-root user with a clean entrypoint and no apps/ copy", () => {
    expect(dockerfile).toMatch(/^USER node$/m);
    expect(dockerfile).toMatch(/^ENTRYPOINT \["\/usr\/local\/bin\/mutiny-entrypoint"\]$/m);
    expect(dockerfile).toMatch(/^WORKDIR \/work$/m);
    expect(dockerfile).not.toMatch(/COPY\s+.*apps\//);
    expect(entrypoint).toContain("exec /usr/local/bin/mutiny");
    expect(entrypoint).toContain("mutiny)");
  });

  it("stages every workspace package reachable from the CLI, core MCP server, script runner and first-party packs", () => {
    const staged = new Set([...headlessPackages, ...Object.keys(headlessPartialFiles)]);
    const missing = reachedPackages().filter((folder) => !staged.has(folder));
    expect(missing).toEqual([]);
  });

  it("keeps browser/editor UI packages and UI/test npm dependencies out of the headless image", () => {
    const forbiddenPackages = [
      "bim-viewer",
      "bim-ui",
      "bim-grid",
      "bim-schedules-ui",
      "bim-devserver",
      "bim-bench",
      "bim-formal",
      "bim-editor",
      "bim-viewer-3d",
      "bim-mcp-packs",
    ];
    for (const pkg of forbiddenPackages) {
      expect(headlessPackages).not.toContain(pkg);
    }

    const forbiddenDeps = [
      "react",
      "react-dom",
      "@radix-ui/react-dialog",
      "@tiptap/core",
      "lucide-react",
      "recharts",
      "camera-controls",
      "jest",
      "eslint",
      "oxlint",
      "typescript",
    ];
    for (const dep of forbiddenDeps) {
      expect(headlessRuntimeDeps).not.toContain(dep);
    }
  });

  it("audits partial package files so zero React or editor UI modules enter the image", () => {
    for (const [folder, relFiles] of Object.entries(headlessPartialFiles)) {
      expect(relFiles).toContain("package.json");
      for (const rel of relFiles) {
        const abs = path.join(ROOT, "packages", folder, rel);
        expect(fs.existsSync(abs)).toBe(true);
        expect(rel).not.toMatch(/\.tsx$/);
        if (rel.endsWith(".ts")) {
          const text = fs.readFileSync(abs, "utf8");
          expect(text).not.toMatch(/from\s*["'](react|react-dom|@radix-ui|@permitzip\/bim-ui|@permitzip\/bim-editor\/editor)/);
        }
      }
    }
  });

  it("wires CI verification and gated GHCR publishing with attestations", () => {
    const ci = fs.readFileSync(CI_YML, "utf8");
    expect(ci).toContain("packages/bim-cli/Dockerfile");
    expect(ci).toContain("packages/bim-cli/scripts/smoke-headless-image.mjs");

    const release = fs.readFileSync(RELEASE_YML, "utf8");
    expect(release).toContain("headless-image:");
    expect(release).toContain("source/packages/bim-cli/Dockerfile");
    expect(release).toContain("ghcr.io/permitzip/mutinybim-headless:v${{ needs.version.outputs.version }}");
    expect(release).toContain("subject-name: ghcr.io/permitzip/mutinybim-headless");
    expect(release).toContain("smoke-headless-image.mjs");
  });
});

it("refuses an existing staging directory without touching its contents", () => {
  const target = fs.mkdtempSync(path.join(tmpdir(), "mutiny-headless-"));
  try {
    const sentinel = path.join(target, "keep.txt");
    fs.writeFileSync(sentinel, "existing file");
    const result = spawnSync(process.execPath, [STAGE_SCRIPT, target], { encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("EEXIST");
    expect(fs.readFileSync(sentinel, "utf8")).toBe("existing file");
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});
