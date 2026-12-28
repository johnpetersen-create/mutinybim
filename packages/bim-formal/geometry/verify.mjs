import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const args = process.argv.slice(2);
const destination = args.shift();
if (!destination) throw new Error("Usage: node verify.mjs <packet-dir> [--rectangle <checkout>] [--diagonal <checkout>]");
const optional = new Map();
while (args.length) {
  const [flag, checkout] = args.splice(0, 2);
  if (!["--rectangle", "--diagonal"].includes(flag) || !checkout || optional.has(flag)) throw new Error("Invalid comparison options.");
  optional.set(flag, resolve(checkout));
}

const packetDir = resolve(destination);
const run = (binary, parameters, cwd) => execFileSync(binary, parameters, { cwd, encoding: "utf8",
  timeout: 90000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
const git = (...args) => run("git", args, root).trim();
const takeHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const node = process.execPath;
const store = (file, content) => {
  writeFileSync(join(packetDir, file), content, { flag: "wx" });
  return { path: file, sha256: takeHash(content) };
};
const sourceRevision = git("rev-parse", "HEAD");
const sources = ["Polygon.lean", "lean-toolchain", "rational.mjs", "room-coverage.mjs", "room-coverage.test.mjs",
  "fixtures.mjs", "compare.mjs", "verify.mjs"];
// An evidence packet's source revision must actually contain the reported code.
if (git("status", "--porcelain", "--", relative(root, here))) {
  throw new Error("Commit the geometry sources before recording a verification packet.");
}
mkdirSync(packetDir, { recursive: true });

const checks = [];
const evidence = (item, id, method, scope, assumptions, tool, outputName, result) => {
  checks.push({ item, id, method, outcome: "pass", scope, assumptions, tool, artifacts: [store(outputName, result)] });
};
const nodeTool = { name: "Node.js", version: process.version };
const tests = run(node, ["--test", "--test-reporter=tap", "room-coverage.test.mjs"], here);
if (!/^# tests [1-9][0-9]*$/m.test(tests) || !/^# fail 0$/m.test(tests) || /^(# skipped|# cancelled) [1-9]/m.test(tests)) {
  throw new Error("The oracle tests did not complete successfully with no skips.");
}
evidence(5, "geometry-oracle-fixtures", "fixture-validated",
  "Exact areas on named flat-plan fixtures and 30 deterministic integral-grid controls.",
  ["Synthetic points in mm. No statement about physical accuracy, room detection, or general correctness of the oracle."],
  nodeTool, "oracle-tests.tap", tests);

const primitiveCheck = run(node, [join(here, "compare.mjs"), "primitives", root], root);
evidence(5, "geometry-kernel-primitives", "implementation-tested",
  "MutinyBIM signed-area and convex/concave clipping primitives on five synthetic controls, without holes in the clipping comparison.",
  ["Only the cases in primitives.json. Main does not yet have the complete floor coverage command."],
  nodeTool, "primitives.json", primitiveCheck);

const leanOut = run("lean", ["Polygon.lean"], here);
const axiomLine = /'MutinyGeometry\.signedDoubleArea_advanceN' (?:depends on axioms: \[(.*?)\]|does not depend on any axioms)/.exec(leanOut);
const axioms = (axiomLine?.[1] ?? "").split(/,\s*/).filter(Boolean);
const allowed = new Set(["propext", "Classical.choice", "Quot.sound"]);
if (!axiomLine || axioms.some((axiom) => !allowed.has(axiom)) || /sorry|warning:|error:/i.test(leanOut)) {
  throw new Error("Lean did not establish the theorem using only the allowed standard axioms.");
}
evidence(6, "geometry-signed-area-rotation", "proved",
  "Lean theorem MutinyGeometry.signedDoubleArea_advanceN for rational vertex lists and any number of cyclic start shifts.",
  ["Only the Lean shoelace sum. Does not prove the JS code, cell partition, overlap classifier, or floating-point kernel.",
    "Transitive axioms: " + (axioms.join(", ") || "none")],
  { name: "Lean", version: run("lean", ["--version"], here).trim() }, "lean.log", leanOut);

for (const [option, checkout] of optional) {
  const mode = option.slice(2);
  const result = run(node, ["--import", "tsx", join(here, "compare.mjs"), mode, checkout], checkout);
  const parsed = JSON.parse(result);
  evidence(5, "geometry-floor-" + mode + "-comparison", "implementation-tested",
    "Floor coverage totals on " + parsed.assertions + " synthetic cases at " + parsed.sourceRevision + " (" + mode + " review branch).",
    ["This is a review-branch comparison, not a claim about a released floor coverage feature.",
      "Only supplied, flat, valid same-level outlines and the numeric tolerance in the attached result."],
    nodeTool, "floor-" + mode + ".json", result);
}
const manifest = { format: "mutinybim-verification/v1", sourceRevision, checks,
  sourceFiles: sources.map((file) => ({ path: file, sha256: takeHash(readFileSync(join(here, file))) })) };
console.log(JSON.stringify(manifest, null, 2));
store("geometry-evidence.json", JSON.stringify(manifest, null, 2) + "\n");
