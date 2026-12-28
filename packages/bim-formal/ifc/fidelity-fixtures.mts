import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Actor, type Opening } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource, readStep, type ReadEntity } from "@permitzip/bim-ifc";
import { landImportOnBranch, type ImportLandDeps } from "../../../services/bim-authority/src/import/land";
import { checkFidelity } from "./check-fidelity.mts";
import { exportFixture, fixtureModel } from "./fixture.mts";

const actor: Actor = { id: "formal-fixture", name: "Synthetic fixture", kind: "human" };
const mm = (value: number) => ({ kind: "length", unit: "mm", value });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Exercise #443's actual importer/authority on three independently specified fixture outcomes. */
async function run(output: string) {
  mkdirSync(output);
  function save(path: string, value: string) {
    writeFileSync(join(output, path), value, { encoding: "utf8", flag: "wx" });
    return { path, sha256: digest(value) };
  }
  const exportResult = exportFixture();
  const file = readStep(exportResult.text);
  const one = (type: string): ReadEntity => {
    const matches = [...file.entities.values()].filter((row) => row.type === type);
    assert.equal(matches.length, 1, `expected one fixture entity ${type}`);
    return matches[0]!;
  };
  const referent = (row: ReadEntity, attribute: number): ReadEntity => {
    const ref = row.args[attribute];
    assert.equal(ref?.kind, "ref");
    if (ref?.kind !== "ref") throw new Error("expected a fixture reference");
    const found = file.entities.get(ref.id);
    assert(found);
    return found;
  };
  const rewrite = (id: number, row: string) => {
    const line = new RegExp(`^#${id}=.*;\\r?$`, "m");
    assert(line.test(exportResult.text), `missing STEP line #${id}`);
    return exportResult.text.replace(line, () => row);
  };
  const door = one("IFCDOOR");
  const fill = one("IFCRELFILLSELEMENT");
  const axis = referent(referent(door, 5), 1);
  const origin = referent(axis, 0);
  assert.equal(axis.type, "IFCAXIS2PLACEMENT3D");
  assert.equal(origin.type, "IFCCARTESIANPOINT");
  const fillOpening = referent(fill, 4);
  assert.equal(fillOpening.type, "IFCOPENINGELEMENT");
  assert.equal(referent(fill, 5).id, door.id);
  const sourceId = exportResult.report.globalIds.door;
  const wall = exportResult.report.globalIds.wall;
  assert(sourceId && wall);
  assert(!file.entities.has(999999));
  const wallGuid = { kind: "global-id", value: wall };
  const fillLine = `#${fill.id}=IFCRELFILLSELEMENT('0000000000000000000001',$,$,$,#${fillOpening.id},#${door.id});`;
  const duplicateFill = `#999999=IFCRELFILLSELEMENT('0000000000000000000002',$,$,$,#${fillOpening.id},#${door.id});`;
  const variants = [
    { id: "preserved", text: exportResult.text, hostOutcome: "preserved", bottomOutcome: "preserved", bottom: 0 },
    { id: "shifted-bottom", text: rewrite(origin.id, `#${origin.id}=IFCCARTESIANPOINT((1500.,0.,75.));`),
      hostOutcome: "preserved", bottomOutcome: "changed", bottom: 75 },
    { id: "ambiguous-host", text: rewrite(fill.id, fillLine + "\n" + duplicateFill),
      hostOutcome: "unread", bottomOutcome: "preserved", bottom: 0 },
  ] as const;
  const artifacts = [];
  let claims = 0;
  let rejectedContradictions = 0;
  for (const variant of variants) {
    const source = readIfcSource(variant.text, { sourceId: `formal-${variant.id}`, label: "Synthetic IFC", disciplines: ["architecture"], collectObjectEvidence: true });
    const base = { ...fixtureModel("missing", false), revision: 0 as ReturnType<typeof fixtureModel>["revision"], elements: {} };
    const host = await InMemoryBranchHost.start(base);
    const deps: ImportLandDeps = {
      createBranch: (input) => host.registry.create({ baseModelId: base.modelId, ...input }),
      closeBranch: async (id) => void (await host.registry.close(id)),
      openBranch: async (id) => {
        const branch = await host.open(id);
        if (!branch) throw new Error(`Fixture branch ${id} was not served`);
        return branch.sequencer;
      },
    };
    const main = await host.main.store.head();
    const result = await landImportOnBranch(deps, { main, source, referenceId: "formal-ref", sourceKey: "v1", branchName: "Synthetic verification", actor });
    assert.equal(result.status, "done");
    if (result.status !== "done") throw new Error("Import did not land");
    assert.equal(canonicalJson(await host.main.store.head()), canonicalJson(main), "An import proposal must not modify Main");
    const branch = await host.open(result.branch.modelId);
    assert(branch);
    const landed = await branch.store.head();
    const nativeDoor: Opening | undefined = Object.values(landed.elements).find((element): element is Opening => element.kind === "opening" && element.provenance?.ifcGlobalId === sourceId);
    assert.equal(nativeDoor?.kind, "opening");
    if (nativeDoor?.kind !== "opening") throw new Error("no native door");
    const nativeHost = landed.elements[nativeDoor.hostId];
    assert(nativeHost?.kind === "wall");
    assert.equal(nativeHost.provenance?.ifcGlobalId, wall);
    assert.deepEqual(nativeDoor.position, { x: 1500, y: 0 });
    const expectations = [
      { sourceId, section: "fieldChecks", label: "Host wall", expected: variant.hostOutcome,
        sourceValue: variant.hostOutcome === "unread" ? null : wallGuid, branchValue: wallGuid },
      { sourceId, section: "openingGeometryChecks", label: "Bottom elevation", expected: variant.bottomOutcome,
        sourceValue: mm(variant.bottom), branchValue: mm(0) },
    ];
    const check = checkFidelity(result.report, expectations);
    assert(check.pass, JSON.stringify(check.failures));
    claims += check.verified.length;
    const contradiction = checkFidelity(result.report, [{ ...expectations[1]!, expected: "changed", sourceValue: mm(999) }]);
    assert(!contradiction.pass, "contradictory independent expectations must not pass");
    rejectedContradictions++;
    artifacts.push(save(`${variant.id}.ifc`, variant.text),
      save(`${variant.id}.receipt.json`, JSON.stringify(result.report, null, 2) + "\n"),
      save(`${variant.id}.expectations.json`, JSON.stringify(expectations, null, 2) + "\n"),
      save(`${variant.id}.check.json`, JSON.stringify(check, null, 2) + "\n"));
  }
  const evidence = {
    format: "mutinybim-verification/v1",
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    checks: [{ item: 8, id: "ifc-proposal-host-and-bottom", method: "implementation-tested", outcome: "pass",
      scope: `${claims} host/elevation claims across three synthetic IFCs on the #443 import path. ${rejectedContradictions} deliberately unrelated expectations refused.`,
      assumptions: ["The fixture holds one IFC wall and door with known dimensions, project scale and origin.", "The independent expected values are limited to these fixture edits.", "This tests the in-memory authority, not every IFC placement or import path."],
      tool: { name: "MutinyBIM IFC and in-memory authority on Node", version: process.version }, artifacts }],
  };
  save("evidence.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify(evidence, null, 2));
}

const [, , directory] = process.argv;
if (process.argv.length !== 3 || !directory) {
  console.error("Usage: node --import tsx fidelity-fixtures.mts <new-output-directory>");
  process.exitCode = 2;
} else {
  try { await run(directory); } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
