/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-919: pipes from a synthetic Revit IFC come in as the person chose where the file is unclear. D-1 and
 * D-2, "Plastic" in the file, come in as the PVC DWV product chosen for that word; D-3, a size PVC DWV doesn't make,
 * stays linked and says so; W-1, copper drawn at its nominal size, comes in at its reviewed size. Each run says what
 * was chosen. The sheet holds a plan and those choices, with no lint finding and no overlap with the rest.
 */
import { buildSheetSceneFor, sheetDrawingArea, sheetProof, validateModel, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { LintEngine, DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { IFC_PIPE_CHOICES_SHEET, IFC_PIPE_CHOICES_X0, IFC_PIPE_CHOICES_Y0, landIfcPipeChoices } from "../src/seed/showcase-ifc-pipe-choices";

const model: ModelState = createShowcaseDemoModel("showcase-g919");
const run = (id: string): RunSegment => {
  const found = model.elements[`imp.g919.g919-${id}`];
  if (found?.kind !== "run_segment") throw new Error(`no run ${id}`);
  return found;
};
const isG919 = (id: string) => id.startsWith("imp.g919.") || id === IFC_PIPE_CHOICES_SHEET;

it("brings the \"Plastic\" drains in as the chosen PVC DWV product, at their exact size, saying what was chosen", () => {
  for (const id of ["d1", "d2"]) {
    expect(run(id).size).toEqual({ shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" });
    expect(run(id).provenance?.importChoices).toEqual([{ kind: "pipe_material", fileMaterial: "Plastic", productId: "plumbing_gas.pvc_dwv_sch40", product: "PVC DWV, schedule 40" }]);
  }
  expect(run("w1").size).toMatchObject({ shape: "pipe", nominalMm: 12.7, material: "copper" });
  expect(run("w1").provenance?.importChoices).toEqual([{ kind: "pipe_size", product: "Copper tube, type L", nominalMm: 12.7, outsideMm: 15.875, drawnMm: 12.7 }]);
});

it("leaves D-3, which PVC DWV doesn't make, linked with that reason", () => {
  expect(model.elements["imp.g919.g919-d3"]).toBeUndefined();
  const before = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !id.startsWith("imp.g919."))) };
  const again = landIfcPipeChoices(before);
  expect([...again.linked]).toEqual([["g919-d3", "it isn't drawn at a listed size of PVC DWV, schedule 40 chosen for its material"]]);
});

it("brings in the elbow the file classes as cold water on its two hot water pipes, joined at both ends", () => {
  const elbow = model.elements["imp.g919.g919-e1"];
  if (elbow?.kind !== "run_fitting") throw new Error("no elbow");
  const system = model.elements[elbow.systemId];
  expect(system).toMatchObject({ kind: "mep_system", name: "G-919 Hot Water", systemKind: "domestic_hot_water" });
  expect([run("h1").systemId, run("h2").systemId]).toEqual([elbow.systemId, elbow.systemId]);
  expect(elbow.ports.map((port) => port.link?.elementId)).toEqual([run("h1").id, run("h2").id]);
});

it("holds the plan and the choices read from the model on G-919, its labels clear", () => {
  const drawn = buildSheetSceneFor(model, IFC_PIPE_CHOICES_SHEET, { projectName: "Showcase" });
  const sheet = model.elements[IFC_PIPE_CHOICES_SHEET];
  if (sheet?.kind !== "sheet") throw new Error("G-919 missing");
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-919").map((e) => e.id)).toEqual([IFC_PIPE_CHOICES_SHEET]);
  const notes = drawn.textBlocks?.filter((b) => b.itemId.startsWith("note-g919-")) ?? [];
  expect(notes).toHaveLength(2);
  for (const note of notes) expect(note.origin.x + note.layout.width).toBeLessThanOrEqual(sheetDrawingArea(sheet).max.x);
  const scene = JSON.stringify(drawn);
  for (const text of ["G-919", "IFC PIPE CHOICES", "D-1: THE FILE SAYS \\\"PLASTIC\\\"; CHOSEN: PVC DWV, SCHEDULE 40", "D-3: STAYS LINKED", "W-1: DRAWN 12.7 MM ACROSS", "E-1: THE FILE CLASSES IT AS COLD WATER"]) expect(scene).toContain(text);
  expect(sheetProof(model, IFC_PIPE_CHOICES_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("adds no model problems but the open ends of its five pipes, and nothing invalid", () => {
  const engine = new LintEngine();
  engine.build(model, []);
  const g919 = (ids: readonly string[]) => ids.some(isG919);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Showcase" })
    .filter((f) => f.rule !== "civil.setback_encroachment")
    .filter((f) => g919(f.elementIds));
  // Three pipes standing alone and two joined only to each other, as the file draws them: their open ends are a true finding, and the only one.
  expect(findings.map((f) => f.rule)).toEqual(Array<string>(5).fill("open-run-end"));
  expect(validateModel(model).filter((i) => g919(i.elementIds ?? []))).toEqual([]);
});

it("keeps more than 61 m clear of the rest of the Showcase", () => {
  const reach = 61_000;
  const near = (p: { x: number; y: number } | undefined) => !!p && typeof p.x === "number" && p.x > IFC_PIPE_CHOICES_X0 - reach && p.x < IFC_PIPE_CHOICES_X0 + 8000 + reach && p.y > IFC_PIPE_CHOICES_Y0 - reach && p.y < IFC_PIPE_CHOICES_Y0 + 5000 + reach;
  const others = Object.values(model.elements).filter((e) => {
    if (e.id.startsWith("imp.g919.")) return false;
    type P = { x: number; y: number };
    const r = e as { position?: P; outline?: readonly P[]; start?: P; end?: P; placement?: { at?: P; start?: P; end?: P; outline?: readonly P[] } };
    return [r.position, r.start, r.end, ...(r.outline ?? []), r.placement?.at, r.placement?.start, r.placement?.end, ...(r.placement?.outline ?? [])].some(near);
  });
  expect(others.map((e) => e.id)).toEqual([]);
});
