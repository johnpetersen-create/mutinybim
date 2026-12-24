/** @jest-environment node */
const { execFileSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { resolve } = require("node:path");

// The standalone app uses node:test with native ESM and real local sockets.
// Include the same suite in the repository's Jest jobs without loading the
// server, mocked WebRTC globals or its timers into the Jest worker.
test("the standalone meeting room passes its Node integration suite", () => {
  const tests = resolve(__dirname, "../tests");
  const files = readdirSync(tests).filter((name) => /\.test\.m[jt]s$/.test(name));
  expect(files.length).toBeGreaterThan(0);
  execFileSync(process.execPath, ["--import", "tsx", "--test", ...files], {
    cwd: tests,
    encoding: "utf8",
    timeout: 45_000,
  });
}, 50_000);
