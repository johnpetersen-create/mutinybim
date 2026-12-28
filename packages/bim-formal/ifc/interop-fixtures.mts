import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStep, type ReadEntity } from "@permitzip/bim-ifc";
import { exportFixture } from "./fixture.mts";
import { checkFidelity } from "./check-fidelity.mts";
import { exportGraph } from "../shacl/export-graph.mts";

const idsCli = fileURLToPath(new URL("check-ids.py", import.meta.url));
const shaclCli = fileURLToPath(new URL("../shacl/check-graph.py", import.meta.url));
const officialFixture = readFileSync(new URL("wall-delivery.ids", import.meta.url), "utf8");

function run(python: string, output: string) {
  mkdirSync(output);
  function save(path: string, text: string) {
    writeFileSync(join(output, path), text, { encoding: "utf8", flag: "wx" });
    return { path, sha256: createHash("sha256").update(text).digest("hex") };
  }
  function command(args: string[], expected: number): string {
    const proc = spawnSync(python, args, { encoding: "utf8", timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected, `Expected exit ${expected}, got ${proc.status}: ${proc.stderr}\n${proc.stdout}`);
    return (proc.status === 2 ? proc.stderr : proc.stdout).replaceAll("\r\n", "\n");
  }
  const pos = exportFixture();
  const file = readStep(pos.text);
  const a = (type: string): ReadEntity => {
    const rows = [...file.entities.values()].filter((row) => row.type === type);
    assert.equal(rows.length, 1, `fixture must export exactly one ${type}`);
    return rows[0]!;
  };
  const idFrom = (entity: ReadEntity, attribute: number) => {
    const token = entity.args[attribute];
    if (token?.kind !== "ref") throw new Error(`Fixture reference missing on ${entity.type}`);
    return token.id;
  };
  const rewrite = (id: number, fn: (row: string) => string) => {
    const re = new RegExp(`^#${id}=.*;\\r?$`, "m");
    assert(re.test(pos.text), `missing synthetic IFC STEP row ${id}`);
    return pos.text.replace(re, fn);
  };

  const boolean = [...file.entities.values()].find((row) =>
    row.type === "IFCPROPERTYSINGLEVALUE" && row.args[0]?.kind === "string" && row.args[0].value === "IsExternal");
  assert(boolean);
  const wrongType = rewrite(boolean.id, (line) => {
    const changed = line.replace("IFCBOOLEAN(.F.)", "IFCLABEL('No')");
    assert.notEqual(changed, line);
    return changed;
  });
  const idsArtifacts = [save("wall-delivery.ids", officialFixture)];
  const idsCases = [
    { id: "false-is-boolean", ifc: pos.text, outcome: "pass", status: 0 },
    { id: "true-is-boolean", ifc: exportFixture("true").text, outcome: "pass", status: 0 },
    { id: "missing-property", ifc: exportFixture("missing").text, outcome: "missing", status: 1 },
    { id: "wrong-ifc-type", ifc: wrongType, outcome: "not-boolean", status: 1 },
    { id: "no-applicable-slab", ifc: pos.text, outcome: null, status: 1, policy: officialFixture.replace("IFCWALL", "IFCSLAB") },
    { id: "unsupported-facet", ifc: pos.text, outcome: null, status: 2, policy: officialFixture.replace("IFCBOOLEAN", "IFCLABEL") },
  ] as const;
  for (const test of idsCases) {
    idsArtifacts.push(save(`ids-${test.id}.ifc`, test.ifc));
    const policy = "policy" in test ? `ids-${test.id}.ids` : "wall-delivery.ids";
    if ("policy" in test) idsArtifacts.push(save(policy, test.policy));
    const response = command([idsCli, join(output, policy), join(output, `ids-${test.id}.ifc`)], test.status);
    if (test.status !== 2) {
      const result = JSON.parse(response);
      assert.equal(result.format, "mutiny-formal-ids/1");
      assert.equal(result.pass, test.status === 0);
      assert.equal(result.checks.length, 1);
      assert.equal(result.checks[0].applicable, test.outcome ? 1 : 0);
      if (test.outcome) assert.equal(result.checks[0].results[0].outcome, test.outcome);
      if (test.status === 0) assert.equal(result.checks[0].results[0].value, test.id === "true-is-boolean");
    } else assert.match(response, /only required IFCBOOLEAN properties are supported/);
    idsArtifacts.push(save(`ids-${test.id}.${test.status === 2 ? "error.txt" : "result.json"}`, response));
  }

  const fill = a("IFCRELFILLSELEMENT");
  const voidRel = a("IFCRELVOIDSELEMENT");
  const doorId = a("IFCDOOR").id;
  const noFill = rewrite(fill.id, () => "");
  const wrongHost = rewrite(voidRel.id, (line) =>
    line.replace(new RegExp(`#${idFrom(voidRel, 4)},#${idFrom(voidRel, 5)}\\);$`), () => `#${doorId},#${idFrom(voidRel, 5)});`));
  assert.notEqual(wrongHost, pos.text, "wrong host mutation must affect the IFC");
  assert(!file.entities.has(999999));
  const ignoredDuplicate = rewrite(fill.id, (line) => line + "\n" +
    `#999999=IFCRELFILLSELEMENT('0000000000000000000002',$,$,$,#${idFrom(fill, 4)},#${doorId});`);
  const shaclArtifacts = [save("wall-hosted-fillers.ttl", readFileSync(new URL("../shacl/wall-hosted-fillers.ttl", import.meta.url), "utf8"))];
  const shaclCases = [
    { id: "hosted", text: pos.text, expected: 0, shape: null, constraint: null },
    { id: "missing-fill", text: noFill, expected: 1, shape: "FillerFillLink", constraint: "MinCountConstraintComponent" },
    { id: "host-is-door", text: wrongHost, expected: 1, shape: "VoidWall", constraint: "ClassConstraintComponent" },
    { id: "duplicate-fill", text: ignoredDuplicate, expected: 1, shape: "FillerFillLink", constraint: "MaxCountConstraintComponent" },
    { id: "no-fillers", text: exportFixture("false", false).text, expected: 1, shape: "DeliveryFillers", constraint: "MinCountConstraintComponent" },
  ] as const;
  let shaclVersion: string | null = null;
  for (const test of shaclCases) {
    const graph = exportGraph(Buffer.from(test.text, "utf8"));
    const input = `shacl-${test.id}.nt`;
    shaclArtifacts.push(save(`shacl-${test.id}.ifc`, test.text), save(input, graph));
    const report = command([shaclCli, join(output, input)], test.expected);
    const parsed = JSON.parse(report);
    assert.equal(parsed.format, "mutiny-formal-shacl/1");
    assert.equal(parsed.tool.name, "pySHACL");
    assert.equal(typeof parsed.tool.version, "string");
    shaclVersion ??= parsed.tool.version;
    assert.equal(parsed.tool.version, shaclVersion);
    assert.equal(parsed.pass, test.expected === 0);
    if (test.shape) {
      assert(parsed.violations.some((result: { shape: string | null; constraint: string | null }) =>
        result.shape === `urn:mutinybim:formal:ifc:${test.shape}` &&
        result.constraint === `http://www.w3.org/ns/shacl#${test.constraint}`), JSON.stringify(parsed.violations));
    }
    shaclArtifacts.push(save(`shacl-${test.id}.result.json`, report));
  }
  assert(shaclVersion);

  // The portability checker must reject a false positive without needing the #443 branch.
  const sourceId = pos.report.globalIds.door;
  assert(sourceId);
  const expected = { sourceId, section: "openingGeometryChecks", label: "Bottom elevation", expected: "changed",
    sourceValue: { kind: "length", unit: "mm", value: 75 }, branchValue: { kind: "length", unit: "mm", value: 0 } };
  const check = { label: expected.label, sourceField: "Synthetic body bottom", outcome: "changed",
    sourceValue: expected.sourceValue, branchValue: expected.branchValue };
  const row = { sourceId, outcome: "converted", openingGeometryChecks: [check] };
  const receipt = { objectEvidence: { total: 1, rows: [row] } };
  assert(checkFidelity(receipt, [expected]).pass);
  const contradiction = { ...row, openingGeometryChecks: [{ ...check, outcome: "preserved" }] };
  assert(!checkFidelity({ objectEvidence: { total: 1, rows: [contradiction] } }, [expected]).pass);
  const duplicate = { ...row, openingGeometryChecks: [check, check] };
  assert(!checkFidelity({ objectEvidence: { total: 1, rows: [duplicate] } }, [expected]).pass);
  assert(!checkFidelity({ objectEvidence: { total: 1, rows: [] } }, [expected]).pass);
  // Actual #443 evidence is emitted by fidelity-fixtures.mts, not claimed by this synthetic receipt test.
  const evidence = {
    format: "mutinybim-verification/v1",
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    checks: [
      { item: 7, id: "ids-required-wall-external", method: "fixture-validated", outcome: "pass",
        scope: "Six IDS controls on synthetic IFC4X3_ADD2 exports cover Boolean presence, datatype, non-vacuity and unsupported input.",
        assumptions: ["The bundled IDS slice uses a single exact entity class and required Boolean property per specification.", "No geometric or IFC schema conformance claim."],
        tool: { name: "MutinyBIM limited IDS checker / Node", version: process.version }, artifacts: idsArtifacts },
      { item: 10, id: "shacl-wall-hosted-fillers", method: "fixture-validated", outcome: "pass",
        scope: "Five graph fixtures cover one good wall-hosted door and four independently rejected relation or coverage errors.",
        assumptions: ["This is a local IFC4X3_ADD2 projection tested against one SHACL Core profile.", "Only the projected door/window, fill, void and wall chain is checked."],
        tool: { name: "pySHACL", version: shaclVersion }, artifacts: shaclArtifacts },
    ],
  };
  save("evidence.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify(evidence, null, 2));
}

const [, , python, output] = process.argv;
if (process.argv.length !== 4 || !python || !output) {
  console.error("Usage: node --import tsx interop-fixtures.mts <python-with-pyshacl> <new-output-directory>");
  process.exitCode = 2;
} else {
  try { run(python, output); } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
