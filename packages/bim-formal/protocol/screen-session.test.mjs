/** Checks that need no Java: the screen session model, its lane in verify.mjs, its claim and its README chart agree. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { items, readPacket, summarize } from "../report.mjs";
import * as screen from "./screen-session.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const modelFile = join(here, "models", screen.moduleName + ".tla");
const model = await readFile(modelFile, "utf8");
const readme = await readFile(join(here, "README.md"), "utf8");
const defined = (name) => new RegExp("^" + name + "(\\([^)]*\\))? ==", "mu").test(model);
const rules = screen.invariants.filter((name) => name !== "TypeOK");
const claim = items.find(({ number }) => number === screen.claimItem);

test("every rule, broken-rule control and witness the lane runs is in the model", () => {
  for (const name of [...screen.invariants, ...screen.witnesses]) assert.ok(defined(name), name + " is not defined");
  const inModel = new Set([...model.matchAll(/Mutant [=#] "([a-z-]+)"/gu)].map((match) => match[1]));
  assert.deepEqual([...inModel].sort(), screen.mutants.map(([mutant]) => mutant).sort());
  assert.match(model, /^Spec == Init \/\\ \[\]\[Next\]_vars$/mu);
  assert.match(model, /^CONSTANT Mutant$/mu);
});

test("each rule has exactly one mutant that must break it", () => {
  assert.deepEqual(screen.mutants.map(([, rule]) => rule).sort(), [...rules].sort());
  for (const [, rule] of screen.mutants) assert.ok(screen.invariants.includes(rule), rule + " is not checked on the model");
});

test("claim 12 asks for the witnesses that the lane produces", () => {
  assert.equal(claim?.id, "screen-session-protocol");
  assert.equal(claim.method, "model-checked");
  assert.deepEqual(claim.assertions.map(({ id }) => id), [screen.assertionId]);
  assert.deepEqual(claim.assertions[0].witnesses, screen.witnesses.map((predicate) => ({
    kind: "tlc",
    path: screen.moduleName + "-" + predicate + "/tlc.log",
    predicate,
    models: [screen.moduleName + "-model/" + screen.moduleName + ".tla", screen.moduleName + "-" + predicate + "/" + screen.moduleName + ".tla"],
  })));
});

test("the README chart names every action of the model", () => {
  const next = model.slice(model.indexOf("\nNext =="), model.indexOf("\nSpec =="));
  const actions = [...next.matchAll(/\b([A-Z][A-Za-z]+)(?:\(|\s|$)/gu)].map((match) => match[1]).filter((name) => name !== "Next");
  assert.ok(actions.length >= 10);
  const chart = readme.slice(readme.indexOf("```mermaid"), readme.indexOf("```", readme.indexOf("```mermaid") + 3));
  assert.ok(chart.length > 20, "the README has no state chart");
  for (const action of new Set(actions)) assert.match(chart, new RegExp("\\b" + action + "\\b", "u"), action + " is missing from the chart");
});

// Synthetic packets shaped like verify.mjs output. They exercise the report's
// coverage rules for claim 12; they are not evidence that the model holds.
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const config = (invariants) => ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE", 'CONSTANT Mutant = "none"', "INVARIANTS " + invariants.join(" "), ""].join("\n");

async function packet(t, skip = new Set()) {
  const root = await mkdtemp(join(tmpdir(), "mutiny-screen-session-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    [screen.moduleName + "-model/" + screen.moduleName + ".tla"]: model,
    [screen.moduleName + "-model/" + screen.moduleName + ".cfg"]: config(screen.invariants),
  };
  for (const predicate of screen.witnesses) {
    if (skip.has(predicate)) continue;
    const label = screen.moduleName + "-" + predicate + "/";
    files[label + screen.moduleName + ".tla"] = model;
    files[label + screen.moduleName + ".cfg"] = config([predicate]);
    files[label + "tlc.log"] = "Error: Invariant " + predicate + " is violated.\nState 1: <Initial predicate>\nState 2: <Start>\n";
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const file = join(root, "evidence.json");
  await writeFile(file, JSON.stringify({
    format: "mutinybim-verification/v1",
    sourceRevision: "b".repeat(40),
    checks: [{
      item: screen.claimItem, id: screen.assertionId, method: "model-checked", outcome: "pass",
      scope: "Synthetic packet for report tests only.", assumptions: ["No model checker ran."],
      tool: { name: "Test fixture", version: "1" },
      artifacts: Object.entries(files).map(([path, text]) => ({ path, sha256: sha256(text) })),
    }],
  }));
  return file;
}

test("the report counts the screen session claim only with every witness", async (t) => {
  const full = summarize(await readPacket(await packet(t)));
  assert.equal(full.find(({ number }) => number === screen.claimItem).status, "model-checked");
  const short = summarize(await readPacket(await packet(t, new Set([screen.witnesses.at(-1)]))));
  const row = short.find(({ number }) => number === screen.claimItem);
  assert.equal(row.status, "not-checked");
  assert.deepEqual(row.coverage[0].missing.map(({ path }) => path), [screen.moduleName + "-" + screen.witnesses.at(-1) + "/tlc.log"]);
});
