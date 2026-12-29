/** @jest-environment node */
const { execFileSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { join, relative, resolve, sep } = require("node:path");

// The pilots' own tests use node:test with native ESM, and root Jest matches no
// .mjs or .mts file. Run every one of them here so CI runs them with the other
// packages' tests. tsx loads the kernel, editor and IFC sources some of them import.
const root = resolve(__dirname, "..");

function testFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "__tests__" ? [] : testFiles(join(dir, entry.name));
    return /\.test\.m[jt]s$/.test(entry.name) ? [relative(root, join(dir, entry.name)).split(sep).join("/")] : [];
  });
}

test("finds the package's tests in every checks folder", () => {
  const files = testFiles(root);
  // Spot checks, so a broken search cannot pass by running nothing.
  for (const file of ["report.test.mjs", "attest.test.mjs", "run-tier.test.mjs", "geometry/room-coverage.test.mjs", "ifc/check-integrity.test.mts", "drawings/schedule.test.mts"]) {
    expect(files).toContain(file);
  }
});

test("the formal verification pilots pass their Node tests", () => {
  const files = testFiles(root);
  // A tier refuses to record with an inherited NODE_OPTIONS, and one could also filter the tests.
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  let tap;
  try {
    tap = execFileSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", ...files], {
      cwd: root, env, encoding: "utf8", timeout: 360_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
  } catch (error) {
    const failed = String(error.stdout ?? "").split("\n").filter((line) => /^\s*not ok /.test(line));
    throw new Error(`node --test failed (${error.status ?? error.signal ?? error.code}):\n${failed.join("\n")}\n${String(error.stderr ?? "").slice(-4000)}`);
  }
  expect(Number(/^# tests (\d+)$/m.exec(tap)?.[1])).toBeGreaterThan(0);
  expect(tap).toMatch(/^# fail 0$/m);
  expect(tap).not.toMatch(/^# (?:skipped|cancelled|todo) [1-9]/m);
}, 380_000);
