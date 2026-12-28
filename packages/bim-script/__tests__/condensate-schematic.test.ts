// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, DEFAULT_SETTINGS, evaluateDiagram, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "../src";
import script from "../examples/condensate-schematic";

installFirstPartyAddOns();

const apply = (m: ModelState, cmd: Command) => withUpgradePolicy(() => true, () => executeCommand(m, cmd));
function edit(m: ModelState, cmd: Command) {
  const result = apply(m, cmd);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

it("draws the cooling unit's condensate outlet through the trap to an indirect receptor", async () => {
  let model: ModelState = { modelId: "test", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: {} };
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:drain" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  for (const batch of output.batches) model = edit(model, batch);
  expect(validateModel(model)).toEqual([]);
  const view = model.elements["cd-view"];
  if (view?.kind !== "view") throw new Error("Missing condensate schematic");
  const diagram = evaluateDiagram(model.elements, view, "imperial");
  expect(diagram?.boxes.filter((box) => !box.pipe).map((box) => box.elementId)).toEqual(["cd-unit", "cd-trap", "cd-receptor"]);
  for (const id of ["cd-pan-link", "cd-trap-link"]) expect(diagram?.boxes.some((b) => b.pipe?.elementIds.includes(asElementId(id)))).toBe(true);
  for (const systemScope of ["cd-trap", "stale-id", "air", "hydronic"]) {
    const focused = evaluateDiagram(model.elements, {
      id: view.id,
      props: { diagram: { kind: "hvac_system_schematic", hints: { systemScope, systemKinds: ["condensate"] } } },
    }, "imperial");
    expect(focused?.equipment).toHaveLength(systemScope === "cd-trap" ? 3 : 0);
  }
  expect(apply(model, { type: "edit_service_link", linkId: "cd-pan-link", sourcePort: "air" }).ok).toBe(false);
  expect(apply(model, { type: "edit_service_link", linkId: "cd-pan-link", design: { mechanical: { service: "heating_water_supply" } } }).ok).toBe(false);
});
