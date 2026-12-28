// SPDX-License-Identifier: Apache-2.0
import { caseworkRuns, measuredRuns, type Command, type ModelState } from "@permitzip/bim-kernel";
import { FURNITURE_PLANS_GROUP, FURNITURE_PLANS_IDS, FURNITURE_PLANS_SHEET } from "./showcase-furniture-plans";

const FT = 304.8;
const IN = 25.4;
/** Base cabinets along the south wall of A-1104's break room, mm from its corner: three that meet and a fourth 3 in. on. */
// Set out the 3 in. gap from the previous cabinet's stored centre. Rounding
// both absolute coordinates independently would print a 2 15/16 in. gap.
const third = Math.round(12 * FT);
const BASES = [["a1104-run-1", 8 * FT], ["a1104-run-2", 10 * FT], ["a1104-run-3", third], ["a1104-run-4", third + 27 * IN]] as const;
/** Their own group, so the sheet's other plans print as before. */
const GROUP = "group-a1104-casework-runs";
const VIEW = "view-a1104-casework-runs";
export const SHOWCASE_CASEWORK_IDS: readonly string[] = [...FURNITURE_PLANS_IDS.casework, ...BASES.map(([id]) => id)];

export function showcaseCaseworkRun(): readonly Command[] {
  return [
    ...BASES.map(([elementId, xMm]): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "component", category: "casework", label: "Base cabinet",
      placement: { kind: "point", position: { x: Math.round(420_000 + xMm), y: Math.round(560_000 + 1.25 * FT) }, rotationDeg: 180 },
      size: { widthMm: 24 * IN, depthMm: 24 * IN, heightMm: 36 * IN },
    })),
    { type: "create_group", groupId: GROUP, name: "A-1104 Casework run", description: "Synthetic base cabinets shown only on A-1104's casework run plan.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: BASES.map(([id]) => id), groupId: GROUP },
    {
      type: "create_view", viewId: VIEW, name: "Casework runs, south wall", viewType: "floor_plan",
      crop: { min: { x: Math.round(420_000 - 1.5 * FT), y: Math.round(560_000 - 1.5 * FT) }, max: { x: Math.round(420_000 + 17.5 * FT), y: Math.round(560_000 + 4 * FT) } },
      props: { level: "Level 1", scale: 32, discipline: "architecture", groupDisplay: { [FURNITURE_PLANS_GROUP]: "show", [GROUP]: "show" }, componentFootprints: { furniture: false, casework: true } },
    },
    { type: "place_viewport", viewportId: "vp-a1104-casework-runs", sheetId: FURNITURE_PLANS_SHEET, viewId: VIEW, center: { x: 650, y: 440 } },
  ];
}

/** A-1104: the room's casework runs, read as `cost.caseworkRuns` reads them. */
export function showcaseCaseworkNote(model: ModelState): Command {
  const review = caseworkRuns(model.elements, { elementIds: SHOWCASE_CASEWORK_IDS });
  const floorRuns = review.runs.filter((r) => r.baseMm <= 1).length;
  const lines = [
    [...measuredRuns`ON THE FLOOR: ${review.totals.onFloorMm}`, { text: ` IN ${floorRuns} RUNS. ` }, ...measuredRuns`ABOVE IT: ${review.totals.aboveFloorMm}.`],
    ...review.runs.filter((r) => r.elementIds.length > 1).map((r) => [
      { text: `SOUTH WALL: ${r.elementIds.length} CABINETS MAKE ONE ` }, ...measuredRuns`${r.lengthMm} RUN.`,
    ]),
    ...review.gaps.map((g) => measuredRuns`A ${g.gapMm} GAP STARTS A NEW RUN. SCRIPT: cost.caseworkRuns.`),
  ];
  return {
    type: "create_text_note", itemId: "note-a1104-casework-runs", ownerId: FURNITURE_PLANS_SHEET, at: { x: 100, y: 440 }, width: 400, textSize: 2.7,
    paragraphs: [{ runs: [{ text: "CASEWORK RUNS", bold: true }] }, ...lines.map((runs) => ({ runs }))],
  };
}
