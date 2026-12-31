// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision, DEFAULT_SETTINGS, planCommit, readModelSnapshot, validateModel, withUpgradePolicy,
  type Command, type Changeset, type ModelState,
} from "@permitzip/bim-kernel";
import { hydronicSchematicGraph } from "@permitzip/bim-pack-mechanical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "../src";
import script from "../examples/refrigerant-rack";

installFirstPartyAddOns();

it("identifies both swapped ends, isolates a 3 m lift and restores the schedule after undo and reload", async () => {
  let model: ModelState = { modelId: "rack", revision: asRevision(0), settings: { ...DEFAULT_SETTINGS, strictProvenance: true }, connections: [], elements: {} };
  const history: Changeset[] = [];
  function apply(command: Command) {
    const d = withUpgradePolicy(() => true, () => planCommit(model, history, {
      idempotencyKey: "rack-" + history.length, baseRevision: model.revision,
      actor: { id: "avery", name: "Avery", kind: "human" }, command,
    }, () => "2026-12-26T00:00:00.000Z"));
    if (!d.ok) throw new Error(d.error.message);
    history.push(d.changeset);
    model = d.model;
  }
  async function run() {
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:rack" });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    return out;
  }
  const built = await run();
  built.batches.forEach(apply);
  expect(validateModel(model)).toEqual([]);
  const edges = hydronicSchematicGraph(model.elements).edges ?? [];
  for (const [line, code] of [["liquid", "RLI"], ["suction", "RSU"]]) {
    const routed = edges.filter(edge => edge.service === "mechanical.refrigerant_" + line);
    expect(routed).toHaveLength(2);
    expect(routed.map(edge => edge.label?.split(" ")[0])).toEqual([code, code]);
  }
  const initial = (await run()).report;
  expect(initial).toEqual(built.report);
  const rows = (lift: number) => ["A", "B"].flatMap(letter => ["liquid", "suction"].map(role => ({
    role, rack: "RACK-1 / " + letter + "-" + role, display: "CASE-" + letter + " / " + role,
    caseMinusRackMm: 500 + (letter === "B" ? lift : 0), charge: "not set", size: "not set", capacity: "not set",
  })));
  expect(initial).toEqual([{ label: "Line schedule", value: rows(0) }]);

  // Change only the service declarations on B. All geometry and links are shared.
  const type = model.elements["display-B"];
  if (type?.kind !== "part_type") throw new Error("Missing B");
  const connectors = type.definition.connectors.map(c => ({ ...c,
    systemKind: c.id === "liquid" ? "mechanical.refrigerant_suction" : "mechanical.refrigerant_liquid",
  }));
  const swapped = { ...model, elements: { ...model.elements, [type.id]: { ...type, definition: { ...type.definition, connectors } } } };
  const issues = validateModel(swapped).filter(i => i.code === "profile_incompatible");
  expect(issues).toHaveLength(2);
  for (const role of ["liquid", "suction"]) {
    expect(issues).toContainEqual(expect.objectContaining({ elementIds: ["B-" + role + (role === "liquid" ? "-s3" : "-s1"), "case-B"] }));
  }
  apply({ type: "move_elements", ids: ["case-B"], delta: { x: 0, y: 0 }, dzMm: 3000 });
  expect((await run()).report).toEqual([{ label: "Line schedule", value: rows(3000) }]);
  apply({ type: "undo", revision: model.revision });
  model = readModelSnapshot(JSON.stringify(model), "rack");
  expect(validateModel(model)).toEqual([]);
  expect((await run()).report).toEqual(initial);

  const elements = { ...model.elements };
  expect(elements["B-liquid-s2"]?.kind).toBe("run_segment");
  delete elements["B-liquid-s2"];
  model = { ...model, elements };
  await expect(run()).rejects.toThrow("Check connections at CASE-B liquid");
});
