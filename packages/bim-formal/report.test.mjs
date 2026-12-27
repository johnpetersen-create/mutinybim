import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateRegistry } from "./claim-registry.mjs";
import { items, readPacket, summarize } from "./report.mjs";

const reportFile = fileURLToPath(new URL("./report.mjs", import.meta.url));
const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const revision = "a".repeat(40);
const reportTest = "includes evidence hashes and reports all eleven items without inventing evidence";
const row = {
  item: 11, id: "report-evidence-contract", method: "implementation-tested", outcome: "pass",
  scope: "Synthetic evidence for evidence reader tests only.", assumptions: ["No production code is executed."],
  tool: { name: "Test fixture", version: "1" },
};
const tap = (name = reportTest, suffix = "") =>
  "TAP version 13\nok 1 - " + name + suffix + "\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";
const ref = (path, contents) => ({ path, sha256: sha256(contents) });

async function packet(t, checks, files, sourceRevision = revision) {
  const root = await mkdtemp(join(tmpdir(), "mutiny-verification-test-"));
  const file = join(root, "evidence.json");
  const folders = new Set();
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    if (dirname(target) !== root && !folders.has(dirname(target))) {
      folders.add(dirname(target));
      await mkdir(dirname(target));
    }
    await writeFile(target, content);
  }
  await writeFile(file, JSON.stringify({
    format: "mutinybim-verification/v1", sourceRevision, checks,
  }));
  t.after(async () => {
    await Promise.all([unlink(file), ...Object.keys(files).map((path) => unlink(join(root, path)))]);
    for (const folder of folders) await rmdir(folder);
    await rmdir(root);
  });
  return { file, root };
}

async function fixture(t, changes = {}, text = tap(), path = "report-tests.tap") {
  return packet(t, [{ ...row, artifacts: [ref(path, text)], ...changes }], { [path]: text });
}

test(reportTest, async (t) => {
  const { file } = await fixture(t);
  const checks = await readPacket(file);
  assert.match(checks[0].packetSha256, /^[0-9a-f]{64}$/u);
  const report = summarize(checks);
  assert.equal(report.length, 11);
  assert.equal(report[10].status, "implementation-tested");
  assert.equal(report[10].claimId, "evidence-report-contract");
  assert.equal(report.filter(({ status }) => status === "not-checked").length, 10);
  assert.equal(report[10].evidence[0].sourceRevision, revision);
});

test("rejects a changed evidence artifact", async (t) => {
  const { file, root } = await fixture(t);
  await writeFile(join(root, "report-tests.tap"), "different output");
  await assert.rejects(readPacket(file), /digest did not match/u);
});

test("rejects escaping paths even if the declared digest looks valid", async (t) => {
  const { file } = await fixture(t, { artifacts: [{ path: "../other", sha256: revision + "a".repeat(24) }] });
  await assert.rejects(readPacket(file), /Invalid artifact/u);
});

test("requires explicit method, scope, tool version and assumptions", async (t) => {
  for (const changes of [{ method: "verified" }, { scope: "" }, { tool: { name: "No version" } }, { assumptions: [] }]) {
    const { file } = await fixture(t, changes);
    await assert.rejects(readPacket(file), /Invalid evidence|requires a scope|must name/u);
  }
});

test("a failing assertion stays failed even alongside a pass", async (t) => {
  const a = await fixture(t);
  const b = await fixture(t, { id: "a-second-check", outcome: "fail" });
  const result = await Promise.all([readPacket(a.file), readPacket(b.file)]);
  assert.equal(summarize(result.flat())[10].status, "failed");
  assert.throws(() => summarize(result[0].concat(result[0])), /Duplicate check/u);
});

test("a passing mutation is not a proof or a passing assertion", async (t) => {
  const { file } = await fixture(t, { role: "mutation" });
  assert.equal(summarize(await readPacket(file))[10].status, "not-checked");
});

test("test evidence does not substitute for a proof", async (t) => {
  const { file } = await fixture(t, { item: 6, id: "geometry-signed-area-rotation", method: "implementation-tested" });
  assert.equal(summarize(await readPacket(file))[5].status, "not-checked");
});

test("CLI has distinct exits for no evidence, check failure and invalid packet", async (t) => {
  const empty = JSON.parse(execFileSync(process.execPath, [reportFile, "--json"], { encoding: "utf8" }));
  assert.deepEqual(empty.items.map((row) => row.number), items.map((item) => item.number));
  assert.equal(spawnSync(process.execPath, [reportFile, "--require-all"]).status, 2);
  const failing = await fixture(t, { outcome: "fail" });
  assert.equal(spawnSync(process.execPath, [reportFile, failing.file]).status, 1);
  await writeFile(failing.file, "not JSON");
  assert.equal(spawnSync(process.execPath, [reportFile, failing.file]).status, 3);
});

const registry = () => ({ format: "mutinybim-claim-registry/v1", claims: structuredClone(items) });
test("registry keys are stable, unique, and connected to a code boundary", () => {
  assert.equal(validateRegistry(registry()).length, 11);
  const dup = registry();
  dup.claims[1].id = dup.claims[0].id;
  assert.throws(() => validateRegistry(dup), /duplicate stable claim ID/u);
  const dupNumber = registry();
  dupNumber.claims[1].number = dupNumber.claims[0].number;
  assert.throws(() => validateRegistry(dupNumber), /duplicate item number/u);
  const missing = registry();
  missing.claims[0].boundary = [];
  assert.throws(() => validateRegistry(missing), /related code paths/u);
  const vacuous = registry();
  vacuous.claims[0].assertions[0].witnesses = [];
  assert.throws(() => validateRegistry(vacuous), /positive witness/u);
  const slipped = registry();
  slipped.claims[0].assertions.push(slipped.claims[0].assertions[0]);
  assert.throws(() => validateRegistry(slipped), /duplicate assertion/u);
});

test("does not accept an unrelated passing TAP test or an unrelated claim ID", async (t) => {
  const { file } = await fixture(t, {}, tap("another test"));
  assert.equal(summarize(await readPacket(file))[10].coverage[0].status, "missing-positive-witness");
  const other = await fixture(t, { id: "unregistered-claim" });
  assert.equal(summarize(await readPacket(other.file))[10].coverage[0].status, "missing-passing-assertion");
});

test("a skipped test or an assertion summary without a positive case is not evidence", async (t) => {
  const skipped = await fixture(t, {}, tap(reportTest, " # SKIP disabled"));
  assert.equal(summarize(await readPacket(skipped.file))[10].coverage[0].status, "missing-positive-witness");
  const listOnly = await fixture(t, {}, "TAP version 13\n# tests 0\n# pass 0\n# fail 0\n# skipped 0\n");
  assert.equal(summarize(await readPacket(listOnly.file))[10].status, "not-checked");
});

test("a witness on a different revision cannot validate a proof claim", async (t) => {
  const assertion = await fixture(t, { item: 6, id: "geometry-signed-area-rotation", method: "proved" });
  const text = tap("shoelace sums use exactly the closed directed edges whose rotation Lean proves");
  const witness = await packet(t, [{ ...row, item: 5, id: "geometry-oracle-fixtures", method: "fixture-validated",
    artifacts: [ref("oracle-tests.tap", text)] }], { "oracle-tests.tap": text }, "b".repeat(40));
  assert.equal(summarize([...(await readPacket(assertion.file)), ...(await readPacket(witness.file))])[5].status, "not-checked");
});

function alloyFixture(mismatch) {
  const files = { "opening.als": "model", "different.als": "not the same model" };
  const entry = (id, role, size, model, sat) => {
    const path = id + "/receipt.json";
    const command = { name: id, type: role === "assertion" ? "check" : "run", overall: size, scopes: ["exactly 2 Snapshot"] };
    if (sat) command.solution = [{ instances: [{}] }];
    files[path] = JSON.stringify({ commands: { [id]: command } });
    return { ...row, item: 4, id, role, method: "model-checked", artifacts: [ref(model, files[model]), ref(path, files[path])] };
  };
  const checks = [
    entry("DeleteKeepsHosts", "assertion", 5, "opening.als", false),
    entry("SplitKeepsHosts", "assertion", 5, "opening.als", false),
    entry("EditableImportKeepsHosts", "assertion", 5, "opening.als", false),
    entry("WitnessDelete", "reachability", mismatch === "bounds" ? 9 : 5, mismatch === "model" ? "different.als" : "opening.als", mismatch !== "unsat"),
    entry("WitnessSplit", mismatch === "mutation" ? "mutation" : "reachability", 5, "opening.als", true),
    entry("WitnessImport", "reachability", 5, "opening.als", true),
  ];
  return [checks, files];
}

test("all Alloy assertion/witness pairs must match within the same model and finite scope", async (t) => {
  const valid = await packet(t, ...alloyFixture());
  assert.equal(summarize(await readPacket(valid.file))[3].status, "model-checked");
  for (const mismatch of ["bounds", "model", "unsat", "mutation"]) {
    const invalid = await packet(t, ...alloyFixture(mismatch));
    assert.equal(summarize(await readPacket(invalid.file))[3].status, "not-checked", mismatch);
  }
});

test("an IDS pass label with no applicable occurrence is not a positive witness", async (t) => {
  const path = "ids-false-is-boolean.result.json";
  const evidence = { format: "mutiny-formal-ids/1", pass: true,
    checks: [{ id: "wall-external", applicable: 0, pass: true, results: [] }] };
  const make = async () => {
    const bytes = JSON.stringify(evidence);
    return packet(t, [{ ...row, item: 7, id: "ids-required-wall-external", method: "fixture-validated",
      artifacts: [ref(path, bytes)] }], { [path]: bytes });
  };
  const vacant = await make();
  assert.equal(summarize(await readPacket(vacant.file))[6].status, "not-checked");
  evidence.checks[0].applicable = 1;
  evidence.checks[0].results = [{ outcome: "pass", value: false }];
  const applicable = await make();
  assert.equal(summarize(await readPacket(applicable.file))[6].status, "fixture-validated");
});

test("TLC witness must reach the named state under the same model and configuration", async (t) => {
  const assertionFolder = "ApprovalApply-model";
  const witnessFolder = "ApprovalApply-WitnessLanding";
  const prepare = async (changed) => {
    const directive = 'SPECIFICATION Spec\nCHECK_DEADLOCK FALSE\nCONSTANT Mutant = "none"\n';
    const testCase = {
      [assertionFolder + "/ApprovalApply.tla"]: "checked model",
      [assertionFolder + "/ApprovalApply.cfg"]: directive + "INVARIANTS ExactIntent\n",
      [witnessFolder + "/ApprovalApply.tla"]: "checked model",
      [witnessFolder + "/ApprovalApply.cfg"]:
        (changed === "config" ? directive.replace("FALSE", "TRUE") : directive) + "INVARIANTS WitnessLanding\n",
      [witnessFolder + "/tlc.log"]:
        (changed === "predicate" ? "Error: Invariant Other is violated.\n" : "Error: Invariant WitnessLanding is violated.\n") +
        (changed === "initial-only" ? "State 1: Initial\n" : "State 1: Initial\nState 2: Finish\n"),
    };
    return packet(t, [{ ...row, item: 3, id: "approval-apply-model", method: "model-checked",
      artifacts: Object.entries(testCase).map(([path, text]) => ref(path, text)) }], testCase);
  };
  assert.equal(summarize(await readPacket((await prepare()).file))[2].status, "model-checked");
  for (const changed of ["config", "predicate", "initial-only"]) {
    assert.equal(summarize(await readPacket((await prepare(changed)).file))[2].status, "not-checked", changed);
  }
});
