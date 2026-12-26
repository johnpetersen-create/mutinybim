/**
 * @jest-environment node
 *
 * Idea #273: "add an instance value to a placed part" that its type does not
 * declare (an asset number). The first step is to document which command
 * does it, with a one-line example.
 *
 * A placed part stores only the values its type declares (plus pack
 * parameters for its class). The refusal for an undeclared key says how to
 * add one, the reference says the same, and the way it names works.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { parts, searchReference, units } from "../src";

function box() {
  const b = parts.part("Fan coil", { type: "400", category: "mechanical_equipment" });
  b.box({ length: units.mm(900), width: units.mm(500), height: units.mm(300) });
  b.instanceParam("panel_name", { label: "Panel name", kind: "text", default: "LP-1" });
  return b.build();
}

function run(model: ModelState, command: Command) {
  // Every peer reads every feature (a part made by a script is gated on it).
  return withUpgradePolicy(() => true, () => executeCommand(model, command));
}

function commit(model: ModelState, command: Command): ModelState {
  const r = run(model, command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function placed(): ModelState {
  const empty: ModelState = { modelId: "mike273", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let m = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "save_part_types", types: [{ typeId: "demo.fcu", definition: box() }] });
  return commit(m, { type: "place_part", partId: "fcu-1", typeId: "demo.fcu", levelId: "L1", position: { x: 0, y: 0 }, mark: "FCU-1" });
}

describe("idea #273: a value the part's type does not declare", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("placing a part refuses a value its type does not declare", () => {
    const m = placed();
    const r = run(m, { type: "place_part", partId: "fcu-2", typeId: "demo.fcu", levelId: "L1", position: { x: 2000, y: 0 }, values: { asset_id: "AHU-7" } });
    expect(r.ok).toBe(false);
  });

  it("set_element_values on an undeclared key says the type has no such parameter, and how to add one", () => {
    const r = run(placed(), { type: "set_element_values", elementIds: ["fcu-1"], values: { asset_id: "AHU-7" } });
    expect(r.ok ? "" : r.error.message).toBe(
      "asset_id isn't a parameter of Part FCU-1's type (400), and isn't a pack parameter (<pack>.<name>); add it to the type as an instance parameter, save the type again and set it with set_parameters, or name the pack parameter",
    );
  });

  it("a declared key still points at set_parameters", () => {
    const r = run(placed(), { type: "set_element_values", elementIds: ["fcu-1"], values: { panel_name: "LP-2" } });
    expect(r.ok ? "" : r.error.message).toMatch(/^panel_name is an instance parameter of Part FCU-1's type: .*set_parameters/);
  });

  it("the way the refusal names works: declare it, save the type again, set it on one part", () => {
    let m = commit(placed(), { type: "set_parameters", id: "fcu-1", scope: "instance", values: { panel_name: "LP-2" } });
    m = commit(m, { type: "place_part", partId: "fcu-2", typeId: "demo.fcu", levelId: "L1", position: { x: 2000, y: 0 }, mark: "FCU-2" });
    const b = parts.part("Fan coil", { type: "400", category: "mechanical_equipment" });
    b.box({ length: units.mm(900), width: units.mm(500), height: units.mm(300) });
    b.instanceParam("asset_id", { label: "Asset number", kind: "text" });
    b.preserveInstanceParams(box());
    m = commit(m, { type: "save_part_types", types: [{ typeId: "demo.fcu", definition: b.build() }] });
    m = commit(m, { type: "set_parameters", id: "fcu-1", scope: "instance", values: { asset_id: "AHU-7" } });
    expect((m.elements["fcu-1"] as PartInstance).values).toMatchObject({ asset_id: "AHU-7", panel_name: "LP-2" });
    expect((m.elements["fcu-2"] as PartInstance).values.asset_id).toBeUndefined();
  });

  it.each(["add an instance value to a placed part", "value the part type does not declare", "add a parameter to one placed part"])('the reference answers "%s"', (query) => {
    const hit = searchReference(query).find((h) => h.name === "PartBuilder.instanceParam");
    expect(hit).toBeDefined();
    expect(hit && "summary" in hit ? hit.summary : "").toMatch(/set_parameters/);
  });
});
