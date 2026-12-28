// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { GATE_COMPARISON_SHEET_ID, gateComparisonSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { DEFAULT_STAGE_SET_ID, DEFAULT_STAGE_SET_VERSION } from "@permitzip/bim-kernel/lifecycle";

/**
 * G-963: the design record against the as-built, gate to gate (#2261, later
 * step 2). A small site office far outside the campus is drawn and the
 * construction documents stage is frozen: the gate keeps the whole model's
 * quantities by basis at that revision. On site a partition was added that
 * the drawings did not show. The second gate carries the
 * "as-built" lineage label on this same sample model. Freezing is a person's sign-off; both gates
 * are never rewritten.
 *
 * The sheet prints a live gate comparison block (`kernel.gate_comparison`):
 * it stores only the two gate ids and reads both gates each time it is drawn,
 * so undoing a freeze, or a gate whose record no longer matches its digest,
 * changes the sheet. `cost.compareGates` reads the same lines in a script and
 * can price both gates with the reader's own list.
 *
 * The seed puts the model back at the first stage after both freezes, as it
 * was before: the stage a model is in decides which saved tables apply, and
 * no other sheet should change.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_090_000;
const Y0 = -760_000;
const mm = (ft: number) => Math.round(ft * FT);
const at = (xFt: number, yFt: number) => ({ x: X0 + mm(xFt), y: Y0 + mm(yFt) });

export const GATE_COMPARE_SHEET = "sheet-g963-design-vs-as-built";
export const GATE_COMPARE_PLAN = "view-g963-plan";
export const GATE_COMPARE_LEVEL = "L1";
export const GATE_COMPARE_GROUP = "group-g963-site-office";
export const GATE_COMPARE_WALLS = ["g963-wall-s", "g963-wall-e", "g963-wall-n", "g963-wall-w"] as const;
/** The partition built on site, not on the drawings. */
export const GATE_COMPARE_PARTITION = "g963-wall-partition";
export const GATE_COMPARE_GATES = { design: "gate-g963-design-record", asBuilt: "gate-g963-as-built" } as const;
export const GATE_COMPARE_BLOCK = "blk-g963-gate-comparison";
/** The cost code the site office's walls carry, so the comparison has a line of their own. */
export const GATE_COMPARE_CODE = { system: "firm:cost_codes", code: "G963-OFFICE" } as const;
const FROZEN_BY = { provider: "unsigned", subject: "showcase-campus-eor", kind: "person", displayName: "Campus EOR" } as const;

const wall = (elementId: string, from: { x: number; y: number }, to: { x: number; y: number }, thicknessIn: number): Command => ({
  type: "create_element", elementId, levelId: GATE_COMPARE_LEVEL, kind: "wall", typeId: "type-wall-interior",
  placement: { kind: "line", start: from, end: to }, size: { thicknessMm: Math.round(thicknessIn * IN), heightMm: mm(10) },
});
const coded = (ids: readonly string[]): Command => ({ type: "set_classification", elementIds: [...ids], system: GATE_COMPARE_CODE.system, code: GATE_COMPARE_CODE.code });

/** The site office as drawn: four walls, grouped so only G-963 shows them. */
export function showcaseGateCompareDesign(): readonly Command[] {
  const corners = [at(0, 0), at(30, 0), at(30, 20), at(0, 20), at(0, 0)];
  return [
    { type: "create_group", groupId: GATE_COMPARE_GROUP, name: "G-963 Site office", description: "A site office drawn, then built with a partition the drawings did not show; shown only on G-963.", defaultVisibility: "hide" },
    ...GATE_COMPARE_WALLS.map((id, i) => wall(id, corners[i] ?? at(0, 0), corners[i + 1] ?? at(0, 0), 6)),
    coded(GATE_COMPARE_WALLS),
    { type: "assign_elements_to_group", ids: [...GATE_COMPARE_WALLS], groupId: GATE_COMPARE_GROUP },
  ];
}

/** Freezes the design record: the construction documents stage, on the main copy. */
export function showcaseGateCompareFreezeDesign(): readonly Command[] {
  return [{ type: "freeze_stage", gateId: GATE_COMPARE_GATES.design, stageId: "construction_documents", label: "Design record (CD issue)", frozenBy: FROZEN_BY, frozenAt: "2026-09-15T15:00:00.000Z" }];
}

/** What was built: the partition. */
export function showcaseGateCompareAsBuilt(): readonly Command[] {
  return [
    wall(GATE_COMPARE_PARTITION, at(12, 0), at(12, 20), 4),
    coded([GATE_COMPARE_PARTITION]),
    { type: "assign_elements_to_group", ids: [GATE_COMPARE_PARTITION], groupId: GATE_COMPARE_GROUP },
  ];
}

/** Freezes the gate with the as-built lineage label, then puts the model back at the first stage, as before. */
export function showcaseGateCompareFreezeAsBuilt(): readonly Command[] {
  return [
    { type: "freeze_stage", gateId: GATE_COMPARE_GATES.asBuilt, stageId: "occupancy", lineageId: "as-built", purpose: "occupancy", label: "As built at handover", frozenBy: FROZEN_BY, frozenAt: "2026-12-01T15:00:00.000Z" },
    { type: "set_stage_plan", stageSetId: DEFAULT_STAGE_SET_ID, stageSetVersion: DEFAULT_STAGE_SET_VERSION, currentStageId: "due_diligence" },
  ];
}

/** G-963's plan, the live gate comparison block, the note and the sheet. Run after both freezes. */
export function showcaseGateCompareSheet(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: GATE_COMPARE_PLAN, name: "Site office as built", viewType: "floor_plan",
      crop: { min: at(-4, -4), max: at(34, 24) },
      props: { level: "Level 1", discipline: "architecture", scale: 96, showLineCodes: false, groupDisplay: { [GATE_COMPARE_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: GATE_COMPARE_SHEET, number: "G-963", name: "DESIGN VS AS-BUILT", discipline: "general", group: "General", sortOrder: 963, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g963-plan", sheetId: GATE_COMPARE_SHEET, viewId: GATE_COMPARE_PLAN, center: { x: 85, y: 180 } },
    {
      // Live: the block stores the two gate ids, nothing it compared.
      type: "add_field_block", itemId: GATE_COMPARE_BLOCK, sheetId: GATE_COMPARE_SHEET, at: { x: 19, y: 30 }, textSize: 2.0,
      block: {
        template: "Gate quantities compared", title: "DESIGN RECORD AGAINST AS-BUILT (LIVE FROM THE TWO GATES)",
        calc: { template: GATE_COMPARISON_SHEET_ID, options: { ...gateComparisonSheetOptions({ from: GATE_COMPARE_GATES.design, to: GATE_COMPARE_GATES.asBuilt }) } },
      },
    },
    {
      type: "create_text_note", itemId: "note-g963-gate-compare", ownerId: GATE_COMPARE_SHEET, at: { x: 170, y: 170 }, width: 170, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WHAT WAS BUILT AGAINST WHAT WAS DRAWN", bold: true }] },
        { runs: [{ text: "The site office was drawn with four walls and the construction documents stage was frozen: that gate keeps the model's quantities by basis. A partition was added on site, then the second gate was frozen with the as-built lineage label." }] },
        { runs: [{ text: "The table compares the two gates each time the sheet is drawn. The site office's walls carry their own cost code, so their lines show one more wall, its length and its face area, with the basis each value rests on. Quantities only: a gate stores no money." }] },
        { runs: [{ text: "The gate-compare example lists the frozen gates with cost.gates(ctx) and compares their quantities with cost.compareGates(ctx, { from, to }). To price both gates privately, add price: { sourceId, reader } to the comparison options and use your own price list." }] },
      ],
    },
  ];
}
