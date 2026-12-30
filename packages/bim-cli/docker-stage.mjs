#!/usr/bin/env node
// Stages the headless MutinyBIM runtime into an output directory for
// packages/bim-cli/Dockerfile: only the CLI, core MCP server, script kit,
// script runner, kernel, first-party packs, their pure-TS support modules,
// and their transitive runtime node_modules (no editor UI, React, browser
// viewer, web app, or test/lint tooling).
//
// Usage: node packages/bim-cli/docker-stage.mjs <new-out-dir>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Workspace packages copied whole (minus tests/docs/node_modules) into the headless image. */
export const HEADLESS_PACKAGES = [
  "bim-agent",
  "bim-ai",
  "bim-authorship",
  "bim-cad",
  "bim-calc",
  "bim-cli",
  "bim-editor-contracts",
  "bim-editor-host",
  "bim-first-party",
  "bim-formula",
  "bim-geometry",
  "bim-ifc",
  "bim-kernel",
  "bim-library",
  "bim-lint",
  "bim-mcp",
  "bim-moves",
  "bim-object-store",
  "bim-pack",
  "bim-pack-architecture",
  "bim-pack-civil",
  "bim-pack-development",
  "bim-pack-electrical",
  "bim-pack-mechanical",
  "bim-pack-plumbing",
  "bim-pack-structural",
  "bim-pack-thermal",
  "bim-plugin",
  "bim-script",
  "bim-script-runner",
  "bim-sheets",
  "bim-sync",
  "bim-units",
];

/**
 * Specific pure-TS, zero-UI files imported from packages whose primary surface
 * is the browser editor, 3D viewer, or deprecated legacy MCP packs.
 * Keeping this list explicit prevents browser/React code from entering the image.
 */
export const HEADLESS_PARTIAL_FILES = {
  "bim-editor": [
    "package.json",
    "src/contracts/bim/part-geometry.ts",
    "src/contracts/bim/questions/draft-email.ts",
    "src/contracts/building-model/installed-packs.ts",
  ],
  "bim-viewer-3d": [
    "package.json",
    "src/native-geometry.ts",
    "src/coords.ts",
    "src/cable-tray-geometry.ts",
    "src/paint-uvs.ts",
    "src/prism-mesh.ts",
    "src/wall-plate.ts",
  ],
  "bim-mcp-packs": [
    "package.json",
    "src/drawings/external-plot.ts",
    "src/support/cut-sheet/pdfjs.ts",
  ],
};

/** Direct external npm runtime packages required by the headless image (no React/UI/test tooling). */
export const HEADLESS_RUNTIME_DEPS = [
  "@modelcontextprotocol/sdk",
  "@napi-rs/keyring",
  "@noble/hashes",
  "@node-projects/acad-ts",
  "@pdf-lib/fontkit",
  "@resvg/resvg-js",
  "@thatopen/fragments",
  "aws4fetch",
  "esbuild",
  "eventsource-parser",
  "fast-xml-parser",
  "fflate",
  "manifold-3d",
  "pdf-lib",
  "pdfjs-dist",
  "saxes",
  "three",
  "tsx",
  "web-ifc",
  "ws",
  "zod",
];

const SKIP_DIRS = new Set(["__tests__", "testing", "node_modules", "dist", "demo"]);

function copyPackageDir(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const from = path.join(srcDir, entry.name);
    const to = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyPackageDir(from, to);
    } else if (entry.isFile()) {
      if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      fs.copyFileSync(from, to);
    }
  }
}

function resolveInstalledDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function collectRuntimeModules(rootDir, roots) {
  const seen = new Set();
  const queue = roots.map((name) => [name, rootDir, false]);
  while (queue.length > 0) {
    const [name, fromDir, optional] = queue.shift();
    const resolved = resolveInstalledDir(name, fromDir);
    if (!resolved) {
      if (!optional) throw new Error(`Missing required headless runtime package: ${name}`);
      continue;
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const pkg = JSON.parse(fs.readFileSync(path.join(resolved, "package.json"), "utf8"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push([dep, resolved, false]);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) queue.push([dep, resolved, true]);
  }
  return [...seen];
}

export function stageHeadless(outDir, rootDir = ROOT) {
  const target = path.resolve(outDir);
  const rootModules = path.join(rootDir, "node_modules");
  // Staging owns only a new directory. An incorrect argument must never
  // overwrite an existing build, a checkout or the caller's working directory.
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(target);
  fs.mkdirSync(path.join(target, "packages"), { recursive: true });
  fs.mkdirSync(path.join(target, "node_modules", "@permitzip"), { recursive: true });

  // Minimal root manifest + tsconfig (tsx and esbuild read tsconfig.json at repoRoot).
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: rootPkg.name, version: rootPkg.version, private: true, license: rootPkg.license, type: rootPkg.type }, null, 2)}\n`,
  );
  fs.copyFileSync(path.join(rootDir, "tsconfig.json"), path.join(target, "tsconfig.json"));
  fs.copyFileSync(path.join(rootDir, "LICENSE"), path.join(target, "LICENSE"));
  if (fs.existsSync(path.join(rootDir, "NOTICE"))) fs.copyFileSync(path.join(rootDir, "NOTICE"), path.join(target, "NOTICE"));

  // Copy full headless workspace packages.
  for (const folder of HEADLESS_PACKAGES) {
    copyPackageDir(path.join(rootDir, "packages", folder), path.join(target, "packages", folder));
  }

  // Copy only the explicitly audited pure-TS files from partial packages.
  for (const [folder, relFiles] of Object.entries(HEADLESS_PARTIAL_FILES)) {
    for (const rel of relFiles) {
      const from = path.join(rootDir, "packages", folder, rel);
      const to = path.join(target, "packages", folder, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }

  // Link @permitzip/* workspaces under /app/node_modules/@permitzip/.
  for (const folder of [...HEADLESS_PACKAGES, ...Object.keys(HEADLESS_PARTIAL_FILES)]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(target, "packages", folder, "package.json"), "utf8"));
    const pkgName = String(manifest.name);
    const linkPath = path.join(target, "node_modules", pkgName);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    const relTarget = path.relative(path.dirname(linkPath), path.join(target, "packages", folder));
    fs.symlinkSync(relTarget, linkPath, "dir");
  }

  // Copy only the resolved transitive runtime npm packages (preserving nested node_modules layout).
  const moduleDirs = collectRuntimeModules(rootDir, HEADLESS_RUNTIME_DEPS);
  for (const resolved of moduleDirs) {
    const rel = path.relative(rootModules, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Unexpected module outside node_modules: ${resolved}`);
    }
    const dst = path.join(target, "node_modules", rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(resolved, dst, {
      recursive: true,
      dereference: true,
      filter: (src) => path.basename(src) !== "node_modules" || src === resolved,
    });
  }

  return {
    packages: HEADLESS_PACKAGES.length,
    partialPackages: Object.keys(HEADLESS_PARTIAL_FILES).length,
    externalModules: moduleDirs.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: docker-stage.mjs <new-out-dir>");
    process.exit(2);
  }
  const summary = stageHeadless(out);
  console.log(`[headless-stage] staged ${summary.packages} packages (+${summary.partialPackages} partial), ${summary.externalModules} external runtime modules into ${out}`);
}
