import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkReplay, outcomeSignature } from "./run-tier.mjs";

const pins = { revision: "test-revision", tree: "test-tree", tools: { node: "test-version", platform: "test-platform" },
  files: [{ path: "test-source", digest: "test-digest" }] };
const completed = (jobs = [{ id: "tool-tests", status: "pass", tests: 15 }]) => ({
  format: "mutinybim-verification-tier/v1", tier: "quick", pins: structuredClone(pins), jobs,
});

test("replay requires matching source, revision and tools before any execution", () => {
  assert.doesNotThrow(() => checkReplay(completed(), "quick", pins));
  const stale = completed();
  stale.pins.revision = "new revision";
  assert.throws(() => checkReplay(stale, "quick", pins), /recorded Git revision and tree/);
  const differentNode = completed();
  differentNode.pins.tools.node = "different Node";
  assert.throws(() => checkReplay(differentNode, "quick", pins), /recorded tool versions/);
  const editedFile = completed();
  editedFile.pins.files[0].digest = "changed source";
  assert.throws(() => checkReplay(editedFile, "quick", pins), /recorded tool source bytes/);
});

test("replay rejects incomplete or unregistered work instead of executing a receipt command", () => {
  assert.throws(() => checkReplay(completed([]), "quick", pins), /completed run/);
  assert.throws(() => checkReplay(completed([{ id: "unlisted", status: "pass" }]), "quick", pins), /recorded tier jobs/);
  assert.throws(() => checkReplay(completed([{ id: "tool-tests", status: "unavailable" }]), "quick", pins), /completed run/);
  assert.throws(() => checkReplay(completed(), "deep", pins), /mismatched/);
});

test("replay compares semantic outcomes without requiring timing or absolute log paths to match", () => {
  const a = [{ id: "tool-tests", status: "pass", tests: 15, ms: 310, log: { path: "old.log" } }];
  const b = [{ id: "tool-tests", status: "pass", tests: 15, ms: 270, log: { path: "new.log" } }];
  assert.deepEqual(outcomeSignature(a), outcomeSignature(b));
  b[0].tests = 14;
  assert.notDeepEqual(outcomeSignature(a), outcomeSignature(b));
  assert.notDeepEqual(outcomeSignature([{ id: "report-readback", status: "pass", claims: [[4, "model-checked"]] }]),
    outcomeSignature([{ id: "report-readback", status: "pass", claims: [[4, "not-checked"]] }]));
});

test("invalid CLI options fail as setup errors", () => {
  const cli = fileURLToPath(new URL("./run-tier.mjs", import.meta.url));
  for (const options of [[], ["--tier", "wrong", "--out", "need-not-exist"], ["--tier", "quick", "--executable", "other"]]) {
    const result = spawnSync(process.execPath, [cli, ...options], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 3);
    assert(result.stderr.trim().length > 0);
  }
});

test("inherited filters cannot record a successful tier with no tests", () => {
  const cli = fileURLToPath(new URL("./run-tier.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--tier", "quick", "--out", "need-not-exist"], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, NODE_OPTIONS: "--test-name-pattern=matches-no-verification-test" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /NODE_OPTIONS/);
});
