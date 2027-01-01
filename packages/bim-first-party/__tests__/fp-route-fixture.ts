/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, builtinFormTemplate, commandSchema, executeCommand, validateModel, withUpgradePolicy, type FormScheduleDefinition, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { applyCommand } from "./fp-fixture";

/** Branches of a synthetic wet main: how far along it, and level (to the side) or vertical (a drop) for how long. */
export interface Branch { at: number; side?: number; drop?: number }

const wet = "fire_protection_wet";
const size = { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" } as const;

/** A wet main turned `deg` in plan, with a head at its end (H0) and one on each branch (H1, H2, …). */
export function wetMain(deg: number, lengthMm: number, branches: readonly Branch[], levelMm = 0): ModelState {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
  const at = (along: number, side = 0) => ({ x: along * c - side * s, y: along * s + side * c });
  let model: ModelState = { modelId: "fp-route-qa", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (input: unknown) => {
    const cmd = commandSchema.parse(input), done = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!done.ok) throw Error(cmd.type + " " + done.error.message);
    model = { ...done.model, revision: asRevision(model.revision + 1) };
  };
  const pipe = { type: "route_run", levelId: "deck", domain: "pipe", elevationMm: 3000, system: { id: "s", kind: wet, name: "FP wet" }, size };
  apply({ type: "create_level", levelId: "deck", name: "Deck", elevationMm: levelMm });
  apply({ ...pipe, system: { ...pipe.system, planHeadings: "any" }, idPrefix: "main", points: [at(0), at(lengthMm)] });
  apply({ type: "set_system_design", systemId: "s", design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams", planHeadings: "any" } } });
  const head = (id: string, position: { x: number; y: number }, z: number, direction: number[]) => {
    const type: PartTypeDefinition = {
      familyName: "QA", typeName: id, category: "pipe_accessory", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
      geometry: [{ kind: "cylinder", center: [0, 0, -10], axis: "z", radius: 10, height: 20 }], symbol: [{ kind: "circle", center: [0, 0], radius: 10 }],
      connectors: [{ id: "inlet", label: "Inlet", domain: "pipe", systemKind: wet, position: [0, 0, 0], direction: direction as [number, number, number], shape: "round", diameter: 25.4, flowDirection: "in", role: "load" }],
    };
    apply({ type: "place_part", partId: id, typeId: id + "-type", levelId: "deck", mark: id, position, offsetMm: z,
      partType: fpDeviceType(type, "sprinkler", measure("k_factor", 5.6, "gpm/psi^0.5"), measure("pressure", 7, "psi")) });
  };
  head("H0", at(lengthMm), 3000, [-c, -s, 0]);
  apply({ type: "connect_runs", a: { elementId: "main-s1", port: "end" }, b: { elementId: "H0", port: "inlet" } });
  branches.forEach(({ at: along, side = 0, drop = 0 }, i) => {
    const id = "H" + (i + 1), towards = Math.sign(side);
    head(id, at(along, side), 3000 - drop, drop ? [0, 0, 1] : [s * towards, -c * towards, 0]);
    apply({ ...pipe, idPrefix: "arm" + (i + 1), from: { kind: "run_branch", segmentId: "main-s1", ...(drop ? { face: "bottom" } : {}) }, to: { kind: "part", partId: id, connectorId: "inlet" },
      points: drop ? [at(along)] : [at(along), at(along, side)] });
  });
  const issues = validateModel(model);
  if (issues.length) throw Error(JSON.stringify(issues));
  return model;
}

export const formOf = (kind: string): FormScheduleDefinition => ({ kind, elementId: "s", template: builtinFormTemplate(kind) });
export const metric = (m: ModelState) => applyCommand(m, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
/** The same model with these outlets marked `mark`, as a repeated or renamed mark leaves them. */
export const marked = (m: ModelState, mark: string, ids: readonly string[]): ModelState => {
  const elements = { ...m.elements };
  for (const id of ids) {
    const part = elements[id];
    if (part?.kind !== "part") throw Error("Missing part " + id);
    elements[id] = { ...part, mark };
  }
  return { ...m, elements };
};
