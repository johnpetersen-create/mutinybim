/** @jest-environment node */
import { PACK_READ_POINT, PackSet, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { GEOMETRY_SOLID_PROGRAM_2_FEATURE, canonicalJson, contentDigestOfSync, utf8Bytes, PARTS_UNIT_CODES_FEATURE, CONNECTOR_ROLE_FEATURE, withUpgradePolicy, SERVICES_REGISTRY_FEATURE, asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, validateModel, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { FIRST_PARTY_ADDONS, installFirstPartyAddOns } from "../src/index";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";

installFirstPartyAddOns();

export function applyCommand(model: ModelState, input: unknown) {
  const cmd = commandSchema.parse(input);
  const r = withUpgradePolicy(f => f === GEOMETRY_SOLID_PROGRAM_2_FEATURE || f === SERVICES_REGISTRY_FEATURE || f === CONNECTOR_ROLE_FEATURE || f === PARTS_UNIT_CODES_FEATURE, () => executeCommand(model, cmd));
  if (!r.ok) throw Error(cmd.type + " " + r.error.message);
  return { ...r.model, revision: asRevision(model.revision + 1) };
}

export function fixture(levelElevation: number) {
  let model: ModelState = {
    modelId: "fp-tee-qa", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  };
  const apply = (input: unknown) => { model = applyCommand(model,input); };
  const wet = "fire_protection_wet";
  apply({ type: "create_level", levelId: "deck", name: "Deck", elevationMm: levelElevation });
  apply({ type: "route_run", idPrefix: "fp", levelId: "deck", domain: "pipe", elevationMm: 2500,
    system: { id: "s", kind: wet, name: "FP wet" },
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
    points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }] });
  const elbow = model.elements["fp-f1"];
  if (elbow?.kind !== "run_fitting") throw Error("Missing elbow");
  const through = elbow.ports.find(p => p.link?.elementId === "fp-s1")?.id;
  apply({ type: "elbow_to_tee", fittingId: elbow.id, through, idPrefix: "tee" });
  apply({ type: "set_system_design", systemId: "s", design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams" } } });
  for (const [id, run] of [["QA-1", "fp-s1"], ["QA-2", "fp-s2"]] as const) {
    const pipe = model.elements[run];
    if (pipe?.kind !== "run_segment") throw Error("Missing run " + run);
    const { x, y, z } = pipe.end;
    const base: PartTypeDefinition = {
      familyName: "QA", typeName: id, category: "pipe_accessory",
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
      geometry: [{ kind: "cylinder", center: [0,0,-10], axis: "z", radius: 10, height: 20 }],
      symbol: [{ kind: "circle", center: [0,0], radius: 10 }],
      connectors: [{ id: "inlet", label: "Inlet", domain: "pipe", systemKind: wet,
        position: [0,0,0], direction: id === "QA-1" ? [-1,0,0] : [0,-1,0], shape: "round", diameter: 25.4, flowDirection: "in", role: "load" }],
    };
    apply({ type: "place_part", partId: id, typeId: id + "-type", levelId: "deck", mark: id,
      partType: fpDeviceType(base, "sprinkler", measure("k_factor",5.6,"gpm/psi^0.5"), measure("pressure",7,"psi")), position: { x, y }, offsetMm: z });
    apply({ type: "connect_runs", a: { elementId: run, port: "end" }, b: { elementId: id, port: "inlet" } });
  }
  const issues = validateModel(model);
  if (issues.length) throw Error(canonicalJson(issues));
  return model;
}

export const read = PackSet.create(FIRST_PARTY_ADDONS).rowsByPack(PACK_READ_POINT)
  .flatMap(p => p.rows).find(p => p.id === "fire_protection.hydraulic_schedule");
export function pin(m: ModelState) {
  return { modelId:m.modelId, revision:m.revision, snapshotDigest:contentDigestOfSync(utf8Bytes(canonicalJson(m))), systemId:"s" };
}
export function run(m: ModelState, input: unknown = pin(m)) {
  if (!read) throw Error("Missing native wet-tree read");
  return read.run(m,input,WHOLE_MODEL_READ_SCOPE);
}
