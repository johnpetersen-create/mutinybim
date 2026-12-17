/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase S-501 (#1209): a precast parking bay from the precast catalogue.
 * The same members reach the framing plan (tee stems dashed), the section
 * (the tee's real outline cut), the schedule (designation, concrete volume
 * and weight from the takeoff) and the printed sheet, and stay off every
 * other view.
 */
import { buildSheetSceneFor, buildViewScene, executeCommand, evaluateScheduleV2, fieldProviderRegistry, sceneToSvg, sheetProof, takeoffTotals, type ModelState } from "@permitzip/bim-kernel";
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import { doubleTeeOfWidth, footingUnsupportedAll, PRECAST_SCHEDULE, precastSectionById, profileProperties, type PrecastSection } from "@permitzip/bim-pack-structural";
import { to } from "@permitzip/bim-units";
import { createShowcaseDemoModel } from "../src/seed";
import { PRECAST_CROSS_SECTION_VIEW, PRECAST_ELEMENT_IDS, PRECAST_PLAN_VIEW, PRECAST_SCHEDULE_VIEW, PRECAST_SHEET } from "../src/seed/showcase-precast";

const FT = 304.8;
const model: ModelState = createShowcaseDemoModel("showcase-precast");
const beams = PRECAST_ELEMENT_IDS.filter((id) => model.elements[id]?.kind === "beam");

it("draws the bay with the precast classes and puts S-501 in the structural set", () => {
  expect(PRECAST_ELEMENT_IDS.every((id) => model.elements[id] !== undefined)).toBe(true);
  expect(beams.map((id) => model.elements[id]).every((el) => el?.kind === "beam" && el.classId === "struct.beam_precast")).toBe(true);
  expect(model.elements[PRECAST_SHEET]).toMatchObject({ kind: "sheet", number: "S-501" });
  for (const vp of ["vp-s501-plan", "vp-s501-cross", "vp-s501-long", "vp-s501-schedule"]) expect(model.elements[vp]).toBeDefined();
  // Every precast column stands on a footing.
  expect(footingUnsupportedAll(model).filter((f) => f.elementIds.some((id) => PRECAST_ELEMENT_IDS.includes(id)))).toEqual([]);
});

it("dashes the double tees' stems in the framing plan", () => {
  const scene = buildViewScene(model, PRECAST_PLAN_VIEW).scene;
  // The plan's own view shows only the bay (its other members are solid); three tees, two stems each, both faces at fine detail.
  const dashed = scene.primitives.filter((p) => p.kind === "line" && (p.dash?.length ?? 0) > 0);
  expect(dashed.length).toBeGreaterThanOrEqual(12);
});

it("cuts the tees' real outline across the bay", () => {
  const scene = buildViewScene(model, PRECAST_CROSS_SECTION_VIEW).scene;
  const scale = 64;
  const fills = scene.primitives.filter((p): p is Extract<typeof p, { kind: "fill" }> => p.kind === "fill" && p.grey > 0 && p.grey < 1);
  const area = fills.reduce((s, f) => s + profileProperties(f.points).areaMm2 * scale * scale, 0);
  // Three 12DT30s and two 8 in. spandrels (72 in. deep): the cut is the tees' outline, not their 12 ft × 30 in. boxes.
  const expected = 3 * to(precastSectionById("12DT30")!.area, "mm2") + 2 * to(precastSectionById("SP72/8")!.area, "mm2");
  expect(area / expected).toBeCloseTo(1, 1);
});

it("schedules each member's designation, concrete volume and weight from the takeoff", () => {
  const ctx = { viewId: PRECAST_SCHEDULE_VIEW, revision: model.revision, registry: fieldProviderRegistry() };
  expect(validateScheduleDefinition(model, PRECAST_SCHEDULE, ctx)).toEqual([]);
  const rows = buildRowSet(model, PRECAST_SCHEDULE, ctx);
  const result = evaluateScheduleV2(rows, PRECAST_SCHEDULE);
  const ramp = ["ramp-dt-1", "ramp-dt-2", "ramp-sp-s", "ramp-sp-n"];
  const bay = PRECAST_ELEMENT_IDS.filter((id) => !id.includes("ftg"));
  expect(result.elementIds.flat().sort()).toEqual([...bay, ...ramp].sort());
  const vol = takeoffTotals(model.elements).filter((t) => t.classId === "struct.beam_precast" && t.measure.key === "qto.volume").reduce((s, t) => s + t.value, 0);
  // 3 × 12DT30 × 60 ft + L42/24 and IT42/24 × 36 ft + 2 × SP72/8 × 62 ft, m³.
  const a = (id: string) => to(precastSectionById(id)!.area, "m2");
  const bayVolume = (3 * a("12DT30") * 60 + (a("L42/24") + a("IT42/24")) * 36 + 2 * a("SP72/8") * 62) * FT * 1e-3;
  // Plumb ends and vertical depth give the ramp members their plan run in this calculation.
  // Showcase snaps the 59.5 ft run to whole millimetres at placement.
  // The ramp's tees are field-topped 12DT30+3s, DT-R2 cut down to 9'-6" (114 in.).
  const cut = to((doubleTeeOfWidth(precastSectionById("12DT30+3")!, 114 * 25.4) as PrecastSection).area, "m2");
  const rampVolume = (a("12DT30+3") + cut + 2 * a("SP60/8")) * Math.round(59.5 * FT) * 1e-3;
  expect(vol).toBeCloseTo(bayVolume + rampVolume, 6);
  const rampPage = sceneToSvg(buildSheetSceneFor(model, "sheet-s202", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(rampPage).toContain("PLAN LENGTH FOR PLUMB ENDS");
  expect(rampPage).not.toContain("MEASURE MEMBERS ALONG THEIR SLOPE");
  const page = sceneToSvg(buildSheetSceneFor(model, PRECAST_SHEET, { projectName: "Showcase" }));
  for (const text of ["12DT30", "IT42/24", "L42/24", "SP72/8", "PC24X24", "PRECAST CONCRETE MEMBER SCHEDULE"]) expect(page).toContain(text);
});

it("keeps S-501's labels clear and the bay off the campus sheets", () => {
  const findings = sheetProof(model, PRECAST_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision");
  expect(findings).toEqual([]);
  const s102 = sceneToSvg(buildSheetSceneFor(model, "sheet-s102", { projectName: "Showcase" }));
  expect(s102).not.toContain("DT-1");
});

it("honors metric units in the precast and sloped ramp schedules and viewport scales", () => {
  const result = executeCommand(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  if (!result.ok) throw new Error(result.error.message);
  for (const id of [PRECAST_SHEET, "sheet-s202"]) {
    const proof = sheetProof(result.model, id, { projectName: "Showcase" });
    expect(proof.findings.filter((finding) => finding.kind === "unit_leak" && finding.source === "generated")).toEqual([]);
  }
});
