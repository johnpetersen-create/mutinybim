/** @jest-environment node */
// @mutinybim-bare-kernel — Reads package files and runs a tiny entry; no model or add-ons.
const { spawnSync } = require("node:child_process");
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const root = resolve(__dirname, "../..");
const launcher = require.resolve("../web.mjs");

/** Every package.json whose scripts npm runs: the root and each workspace or app. */
function packageFiles() {
  const files = [join(root, "package.json")];
  for (const dir of ["apps", "packages", "services"]) {
    const base = join(root, dir);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const file = join(base, name, "package.json");
      if (existsSync(file)) files.push(file);
    }
  }
  return files;
}

// `VAR=value cmd` is POSIX shell syntax; npm runs scripts with cmd.exe on Windows, where it fails.
const INLINE_ENV = /(^|&&\s*|\|\|\s*|;\s*)[A-Za-z_][A-Za-z0-9_]*=\S/;

test("no npm script sets a variable inline, which cmd.exe cannot run", () => {
  const offenders = [];
  for (const file of packageFiles()) {
    const scripts = JSON.parse(readFileSync(file, "utf8")).scripts ?? {};
    for (const [name, command] of Object.entries(scripts)) {
      if (INLINE_ENV.test(command)) offenders.push(`${file.slice(root.length + 1)}: ${name}`);
    }
  }
  expect(offenders).toEqual([]);
});

test("the web scripts start through the launcher", () => {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  expect(scripts.web).toBe("node scripts/web.mjs apps/mutinybim-web/src/server.ts");
  expect(scripts["web:reset-password"]).toBe("node scripts/web.mjs apps/mutinybim-web/src/admin.ts reset-password");
  expect(scripts["web:confirm-email"]).toBe("node scripts/web.mjs apps/mutinybim-web/src/admin.ts confirm-email");
});

describe("scripts/web.mjs", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "web-launcher-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("runs the entry under tsx with the app's tsconfig, passes arguments on and keeps the exit code", () => {
    const entry = join(dir, "entry.ts");
    writeFileSync(entry, 'const n: number = 3;\nconsole.log(JSON.stringify({ tsconfig: process.env.TSX_TSCONFIG_PATH, args: process.argv.slice(2), keep: process.env.WEB_LAUNCHER_KEEP }));\nprocess.exitCode = n;\n');
    const env = { ...process.env, WEB_LAUNCHER_KEEP: "yes" };
    delete env.TSX_TSCONFIG_PATH;
    const run = spawnSync(process.execPath, [launcher, entry, "person@example.com", "--flag"], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(3);
    expect(JSON.parse(run.stdout.trim().split("\n").pop())).toEqual({
      tsconfig: "apps/mutinybim-web/tsconfig.runtime.json",
      args: ["person@example.com", "--flag"],
      keep: "yes",
    });
  }, 60_000);

  test("names its usage without an entry", () => {
    const run = spawnSync(process.execPath, [launcher], { encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Usage: node scripts/web.mjs <entry.ts>");
  });
});
