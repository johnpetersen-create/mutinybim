// SPDX-License-Identifier: Apache-2.0
import { runInsulationTakeoff } from "@permitzip/bim-calc";
import { areaText, lengthText, unitSystemOf, type Command, type ModelState } from "@permitzip/bim-kernel";

/** M-410 (#230): the insulation on a lined trunk, a wrapped round duct and a bare branch, measured from the runs. Off the campus and hidden in every other view. */
export const RUN_INSULATION_SHEET = "sheet-m410";
export const RUN_INSULATION_SYSTEM = "sys-m410-insulation";
const GROUP = "group-m410", PLAN = "view-m410-plan";
const FT = 304.8, IN = 25.4, X0 = 500_000, Y0 = 300_000, WASTE = 0.1;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const system = { id: RUN_INSULATION_SYSTEM, kind: "supply_air" as const, name: "Insulated supply (M-410 demo)" };

export function showcaseRunInsulationRuns(): readonly Command[] {
  const run = { type: "route_run" as const, levelId: "L1", domain: "duct" as const, system, elevationMm: 10 * FT };
  return [
    { ...run, idPrefix: "m410-trunk", size: { shape: "rect", width: 24 * IN, height: 12 * IN }, insulation: { kind: "liner", thicknessMm: IN, material: "Duct liner" }, points: [at(0, 12), at(30, 12)] },
    // Keep the 1.5D bend radius with a continuous surface for the insulation shell in IFC.
    { ...run, idPrefix: "m410-round", fittings: { elbow_round: { family: "duct.elbow.round_smooth" } }, size: { shape: "round", diameter: 10 * IN }, insulation: { kind: "wrap", thicknessMm: 2 * IN, material: "Duct wrap" }, points: [at(0, 6), at(20, 6), at(20, 0)] },
    { ...run, idPrefix: "m410-bare", size: { shape: "rect", width: 10 * IN, height: 8 * IN }, insulation: null, points: [at(24, 6), at(32, 6)] },
  ];
}

/** Run after `showcaseRunInsulationRuns`. */
export function showcaseRunInsulationSheet(model: ModelState): readonly Command[] {
  const units = unitSystemOf(model);
  const take = runInsulationTakeoff(model.elements, { systemIds: [RUN_INSULATION_SYSTEM], wasteRatio: WASTE });
  const m = (v: number) => lengthText(v * 1000, units), m2 = (v: number) => areaText(v * 1e6, units);
  const rows = [
    ...take.lines.map((l) => [
      { text: `${l.material ?? l.kind}, ${lengthText(l.thicknessMm, units)} thick, on ${l.size}: `, bold: true },
      { text: `${m(l.lengthM)} of straight duct, ${m2(l.onMetalM2)} against the duct and ${m2(l.exposedM2)} on the other face. With 10% waste, order ${m2(l.withWaste?.onMetalM2 ?? l.onMetalM2)} by the face against the duct.` },
    ]),
    ...take.bare.map((b) => [{ text: "No insulation: ", bold: true }, { text: `${m(b.lengthM)} of duct. Whether it needs any isn't judged.` }]),
    ...take.fittingsNotMeasured.map((f) => [{ text: "Not measured: ", bold: true }, { text: `${f.count} insulated ${f.fittingType}. Add its insulation by hand.` }]),
  ];
  const ids = Object.keys(model.elements).filter((id) => id.startsWith("m410-"));
  return [
    { type: "create_group", groupId: GROUP, name: "M-410 Duct insulation", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Insulated ducts", viewType: "floor_plan", crop: { min: at(-2, -2), max: at(34, 15) },
      props: { level: "Level 1", discipline: "mechanical", scale: 24, groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: RUN_INSULATION_SHEET, number: "M-410", name: "DUCT INSULATION TAKEOFF", discipline: "mechanical", group: "Mechanical", sortOrder: 420 },
    { type: "place_viewport", viewportId: "vp-m410-plan", sheetId: RUN_INSULATION_SHEET, viewId: PLAN, center: { x: 390, y: 370 } },
    {
      type: "create_text_note", itemId: "note-m410", ownerId: RUN_INSULATION_SHEET, at: { x: 110, y: 215 }, width: 560, textSize: 3.8,
      paragraphs: [
        { runs: [{ text: "INSULATION MEASURED FROM THE DUCTS WHEN THIS SHEET WAS BUILT", bold: true }] },
        ...rows.map((runs) => ({ runs })),
        { runs: [{ text: "The 10% is an example. Laps, stretch-out, tape and jackets are not included, and nothing is priced. Run cost.runInsulation after edits." }] },
      ],
    },
  ];
}
