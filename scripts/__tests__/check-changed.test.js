/** @jest-environment node */
// @mutinybim-bare-kernel — Git fixtures need no model or add-ons.
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");

// Never inherit a caller's worktree, index or hooks in a disposable repo.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
env.GIT_CONFIG_GLOBAL = require("node:os").devNull;
env.GIT_CONFIG_NOSYSTEM = "1";
let cwd;
const git = (...args) => execFileSync("git", args, { cwd, env });
const write = name => writeFileSync(join(cwd, name), "export const value = 1;");
function check(...args) {
  return spawnSync(process.execPath, [require.resolve("../check-changed.mjs"), "--dry-run", ...args], {
    cwd, encoding: "utf8", env: { ...env, npm_execpath: "npm" },
  });
}

function mockSelection(count) {
  const suites = Array.from({ length: count }, (_, i) => `test-${i}.test.ts`);
  mkdirSync(join(cwd, "node_modules/jest/bin"), { recursive: true });
  writeFileSync(join(cwd, "node_modules/jest/bin/jest.js"), `console.log('${JSON.stringify(suites)}')`);
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "check-changed-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "noreply@github.com");
  git("remote", "add", "origin", "https://github.com/permitzip/mutinybim.git");
  mkdirSync(join(cwd, "packages"));
  write("packages/old.ts");
  writeFileSync(join(cwd, ".gitignore"), "node_modules/\nignored.ts\n");
  git("add", ".");
  git("commit", "-qm", "base (#1)");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

test("lint and Jest get the same branch, staged, working and untracked paths", () => {
  // A direct diff against the newer target would also select its manifest.
  write("package.json");
  git("add", ".");
  git("commit", "-qm", "upstream");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-qc", "topic", "HEAD^");
  write("packages/branch.ts");
  git("add", ".");
  git("commit", "-qm", "branch");
  write("packages/staged.tsx");
  git("add", ".");
  writeFileSync(join(cwd, "packages/old.ts"), "export {};");
  write("packages/new test.test.ts");
  write("packages/ignored.ts");
  mockSelection(1);
  const { status, stdout } = check();
  expect(status).toBe(0);
  const files = '"./packages/branch.ts" "./packages/new test.test.ts" "./packages/old.ts" "./packages/staged.tsx"';
  expect(stdout).toContain(`"--" ${files}\n`);
  expect(stdout).toContain(`"--findRelatedTests" ${files}\n`);
  expect(stdout).toMatch(/npm "run" "check:guards"[^]*npm "run" "typecheck"/);
  expect(check("--base", "HEAD").stdout).not.toContain("branch.ts");
});

test("clean and Markdown-only trees skip work, missing history fails", () => {
  expect(check().stdout).toContain("No changes");
  write("README.md");
  const { stdout } = check();
  expect(stdout).toContain("Skipping Markdown: README.md");
  expect(stdout).not.toContain("check:guards");
  const missing = check("--base", "unknown");
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Fetch the base");
});

test.each([0, 100, 101])("bounds a selection of %i suites", count => {
  write("packages/local.ts");
  mockSelection(count);
  const { status, stdout, stderr } = check();
  expect(stdout).toContain(`Jest selected ${count} suites`);
  if (count > 100) {
    expect(status).toBe(1);
    expect(stderr).toContain("npm run check:quality");
    expect(stdout).not.toContain("eslint.js");
    return;
  }
  expect(status).toBe(0);
  expect(stdout).toMatch(/eslint\.js.*typecheck/s);
  if (count === 0) {
    expect(stdout).not.toContain("--runTestsByPath");
    expect(stdout).toContain("Skipping Jest execution");
  } else {
    expect(stdout).toMatch(/typecheck.*--maxWorkers=2.*--workerIdleMemoryLimit=1GB.*--runTestsByPath.*test-99\.test\.ts/s);
  }
});

test.each([
  "package.json", "tools/jest/setup.cjs", "packages/types.d.ts", "packages/tsconfig.json", "rename",
  "packages/bim-script/examples/example.ts", "packages/README.md", "docs/reference/topic.md", "docs/SCRIPTING-COVERAGE.md",
])(
  "%s requires full checks after the source checks, even alongside a local edit", file => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    write("packages/local.ts");
    if (file === "rename") renameSync(join(cwd, "packages/old.ts"), join(cwd, "packages/new.ts"));
    else write(file);
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npm run check:quality");
    expect(result.stdout).toContain('npm "run" "check:guards"');
    expect(result.stdout).not.toContain("--findRelatedTests");
  },
);
