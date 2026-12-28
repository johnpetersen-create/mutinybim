// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { defineScript, mechanical, runScript, sliceModel } from "../src";
import script from "../examples/hydronic-outlet";

installFirstPartyAddOns();

const apply = (m: ModelState, cmd: Command) => withUpgradePolicy(() => true, () => executeCommand(m, cmd));
function edit(m: ModelState, cmd: Command) {
  const result = apply(m, cmd);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

let model: ModelState;
const link = {
  type: "create_service_link" as const, linkId: "branch", adapter: "mechanical", sourceId: "heater", sourcePort: "water",
  members: [{ elementId: "second", connector: "inlet" }],
};

beforeAll(async () => {
  model = { modelId: "test", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: {} };
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:heater" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  for (const batch of output.batches) model = edit(model, batch);
  model = edit(model, { type: "plan_part", partId: "second", typeId: "example.coil" });
});

it("uses the named water outlet through the script and the direct command", () => {
  expect(validateModel(model)).toEqual([]);
  expect(model.elements["water-link"]).toMatchObject({ adapter: "mechanical", source: { port: "water" }, members: [{ elementId: "coil", connector: "inlet" }] });
  expect(model.elements.heater).toMatchObject({ feeds: ["water-link"] });
  expect(model.elements.coil).toMatchObject({ served: { inlet: "water-link" } });
  const direct = edit(model, link);
  expect(direct.elements.second).toMatchObject({ served: { inlet: "branch" } });
  expect(apply(direct, { ...link, linkId: "duplicate" }).ok).toBe(false);
});

it("keeps ordinary air validation and rejects a service that disagrees with the selected outlet", () => {
  for (const sourcePort of ["intake", "discharge", "unknown"]) {
    expect(apply(model, { ...link, sourcePort }).ok).toBe(false);
  }
  const { sourcePort: _port, ...defaultLink } = link;
  expect(apply(model, defaultLink).ok).toBe(false);
  expect(apply(model, { ...link, design: { mechanical: { service: "chilled_water_supply" } } }).ok).toBe(false);
  expect(apply(model, { type: "edit_service_link", linkId: "water-link", sourcePort: "intake" }).ok).toBe(false);
  expect(apply(model, { type: "edit_service_link", linkId: "water-link", design: { mechanical: { service: "outside_air" } } }).ok).toBe(false);
});

it("adds only matching receiving ports, even on a member with ducts and several pipe services", () => {
  const coil = model.elements["example.coil"];
  const heater = model.elements["example.heater"];
  if (coil?.kind !== "part_type" || heater?.kind !== "part_type") throw new Error("Missing types");
  const inlet = coil.definition.connectors[0]!;
  const mixed = edit(model, { type: "plan_part", partId: "mixed", typeId: "example.mixed", partType: {
    ...coil.definition, connectors: [inlet, ...heater.definition.connectors, { ...inlet, id: "cold", systemKind: "chilled_water_supply" }],
  } });
  for (const connector of ["intake", "water", "cold", "unknown"]) {
    expect(apply(mixed, { ...link, members: [{ elementId: "mixed", connector }] }).ok).toBe(false);
  }
  const extended = edit(mixed, { type: "add_link_members", linkId: "water-link", members: [{ elementId: "mixed" }] });
  expect(extended.elements.mixed).toMatchObject({ served: { inlet: "water-link" } });
  expect(apply(extended, { type: "add_link_members", linkId: "water-link", members: [{ elementId: "mixed", connector: "intake" }] }).ok).toBe(false);
  const air = edit(extended, { ...link, sourcePort: "intake", members: [{ elementId: "mixed", connector: "intake" }] });
  expect(air.elements.mixed).toMatchObject({ served: { intake: "branch", inlet: "water-link" } });
});

it("checks both ends of planned links when library definitions change in place", () => {
  const heater = model.elements["example.heater"];
  const coil = model.elements["example.coil"];
  if (heater?.kind !== "part_type" || coil?.kind !== "part_type") throw new Error("Missing types");
  const originalName = heater.definition.typeName;
  const save = { type: "save_part_types" as const, label: "Refresh equipment" };
  const renamed = { typeId: heater.id, definition: { ...heater.definition, typeName: "Updated" } };
  const withoutOutlet = { ...renamed, definition: { ...renamed.definition, connectors: heater.definition.connectors.filter(c => c.id !== "water") } };
  const cold = { typeId: coil.id, definition: {
    ...coil.definition, connectors: coil.definition.connectors.map(c => ({ ...c, systemKind: "chilled_water_supply" as const })),
  } };
  for (const types of [[withoutOutlet], [renamed, cold], [cold, renamed]]) {
    expect(apply(model, { ...save, types })).toMatchObject({ ok: false, error: { code: "has_dependents" } });
  }
  expect(model.elements[heater.id]).toMatchObject({ definition: { typeName: originalName } });
  const updated = edit(model, { ...save, types: [renamed] });
  expect(updated.elements[heater.id]).toMatchObject({ definition: { typeName: "Updated" } });
  expect(updated.elements["water-link"]).toEqual(model.elements["water-link"]);
  expect(validateModel(updated)).toEqual([]);
});

it("keeps an outlet when the source is retyped and refuses incompatible replacements at either end", () => {
  const src = model.elements["example.heater"];
  if (src?.kind !== "part_type") throw new Error("Missing heater");
  const set = { type: "set_part_type" as const, partIds: ["heater"], typeId: "replacement" };
  const next = edit(model, { ...set, partType: { ...src.definition, typeName: "Updated" } });
  expect(next.elements["water-link"]).toMatchObject({ source: { port: "water" } });
  expect(apply(model, { ...set, partType: { ...src.definition, connectors: src.definition.connectors.filter(c => c.id !== "water") } }).ok).toBe(false);
  expect(apply(model, { ...set, partIds: ["coil"], typeId: "example.heater" }).ok).toBe(false);
});

it("leaves a custom adapter in charge of its logical ports", () => {
  const custom = edit(model, { ...link, adapter: "test.signal", members: [{ elementId: "second", connector: "logical" }] });
  expect(custom.elements.second).toMatchObject({ served: { logical: "branch" } });
});

it("keeps control signals logical while a duct outlet still needs an air member", async () => {
  const run = (signal: boolean) => {
    const s = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) {
      mechanical.linkSystems(ctx, { id: "test", sourceId: "heater", sourcePort: "intake",
        members: [{ elementId: "second", connector: "control" }], design: { kind: signal ? "signal" : "flow" } });
    } });
    return runScript(s, { slice: sliceModel(model, s.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:test" });
  };
  await expect(run(false)).rejects.toThrow(/no air duct connector/);
  const out = await run(true);
  if (out.kind !== "edits") throw new Error("Expected a signal");
  expect(out.batches.reduce(edit, model).elements.test).toMatchObject({ adapter: "controls" });
});

it("checks existing logical ends when moving or retyping to a named water outlet", () => {
  // Before the unit type is known, a mechanical link may use logical names.
  const planned = edit(model, { type: "plan_part", partId: "planned", typeId: "example.coil" });
  const serve = (connector: string) => edit(planned, {
    ...link, sourceId: "planned", members: [{ elementId: "second", connector }],
  });
  const retype = { type: "set_part_type" as const, typeId: "example.heater", partIds: ["planned"] };
  const custom = edit(planned, {
    ...link, sourceId: "planned", adapter: "test.signal", members: [{ elementId: "second", connector: "signal" }],
  });
  expect(edit(custom, retype).elements.branch).toMatchObject({ source: { port: "water" }, members: [{ connector: "signal" }] });
  const move = { type: "edit_service_link" as const, linkId: "branch", sourceId: "heater" };
  for (const cmd of [move, retype]) {
    expect(apply(serve("not-an-inlet"), cmd).ok).toBe(false);
    const connected = edit(serve("inlet"), cmd);
    expect(connected.elements.branch).toMatchObject({ source: { port: "water" }, members: [{ elementId: "second", connector: "inlet" }] });
    expect(validateModel(connected)).toEqual([]);
  }
});

it("retains an explicit service outlet across equivalent source replacements", () => {
  const replacement = edit(model, { type: "plan_part", partId: "replacement", typeId: "example.heater" });
  const moved = edit(replacement, { type: "edit_service_link", linkId: "water-link", sourceId: "replacement" });
  expect(moved.elements["water-link"]).toMatchObject({ source: { elementId: "replacement", port: "water" } });
  expect(validateModel(moved)).toEqual([]);
});
