// SPDX-License-Identifier: Apache-2.0
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import type { Command } from "@permitzip/bim-kernel";
import type { BoxFillResult } from "@permitzip/bim-pack-electrical";

/**
 * E-208: box fill at two receptacles on the shared wall, one exactly at its
 * limit and one over it. The devices are the model's. The model has no box or
 * wire inventory, so the boxes and wires are example inputs, and the sheet
 * says so. Nothing is added to the building but a plan and the sheet.
 */
const FT = 304.8;

export const BOX_FILL_SHEET = "sheet-e208";
export const BOX_FILL_NOTE = "note-e208-box-fill";
const PLAN = "view-e208-plan";
const EDITION = "2023";

const wires = {
  conductors: [{ size: "12", count: 4 }], equipment_grounds: [{ size: "12", count: 2 }],
  internal_clamps: 1, luminaire_studs: 0, luminaire_hickeys: 0, terminal_blocks: [], volume_source: "example marking",
};
export const BOX_FILL_CASES = [
  { box: "R-02", what: "DUPLEX, ONE STRAP", inputs: { ...wires, box: "R-02", box_volume_in3: 18, devices: [{ label: "Duplex", largest_conductor: "12", gangs: 1 }] } },
  { box: "Q-01", what: "QUAD, TWO STRAPS", inputs: { ...wires, box: "Q-01", box_volume_in3: 21, devices: [{ label: "Left duplex", largest_conductor: "12", gangs: 1 }, { label: "Right duplex", largest_conductor: "12", gangs: 1 }] } },
] as const;

export function showcaseBoxFill(): readonly BoxFillResult[] {
  return BOX_FILL_CASES.map(({ inputs }) => {
    const result = builtinCalcRegistry().run({ calc: "nec.box_fill", inputs, necEdition: EDITION });
    if (!result.ok) throw new Error(`Showcase E-208: ${result.reason}`);
    return result.run.detail as BoxFillResult;
  });
}

export function showcaseBoxFillSheet(): readonly Command[] {
  const lines = showcaseBoxFill().map((r, i) => {
    const example = BOX_FILL_CASES[i];
    if (!example || r.requiredIn3 === null || r.availableIn3 === null || r.utilization === null) throw new Error("Showcase E-208: the example inventory is incomplete");
    const part = (name: string) => r.contributions.filter((c) => c.part === name).reduce((sum, c) => sum + c.volumeIn3, 0);
    const parts = [["WIRES", "conductors"], ["DEVICES", "devices"], ["CLAMPS", "clamps"], ["GROUNDS", "equipment_grounds"]].map(([label = "", name = ""]) => `${label} ${part(name)}`).join(" + ");
    return `${example.box}, ${example.what}: ${parts} = ${r.requiredIn3} in³ NEEDED, ${r.availableIn3} in³ GIVEN, ${(r.utilization * 100).toFixed(1)} %. ${r.status === "within_limit" ? "WITHIN THE LIMIT." : "OVER THE LIMIT."}`;
  });
  return [
    {
      type: "create_view", viewId: PLAN, name: "Receptacles checked for box fill", viewType: "floor_plan", crop: { min: { x: 26 * FT, y: 3 * FT }, max: { x: 42 * FT, y: 12 * FT } },
      props: { level: "Level 1", scale: 24, discipline: "electrical", hiddenCategories: ["grids"] },
    },
    { type: "create_sheet", sheetId: BOX_FILL_SHEET, number: "E-208", name: "BOX FILL AT TWO RECEPTACLES", discipline: "electrical", group: "Electrical", sortOrder: 206 },
    { type: "place_viewport", viewportId: "vp-e208-plan", sheetId: BOX_FILL_SHEET, viewId: PLAN, center: { x: 330, y: 380 } },
    {
      type: "create_text_note", itemId: BOX_FILL_NOTE, ownerId: BOX_FILL_SHEET, at: { x: 90, y: 190 }, width: 520, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: `BOX FILL, NEC ${EDITION} 314.16(B), CALCULATED AT SETUP`, bold: true }] },
        ...[
          "EXAMPLE INPUTS, NOT READ FROM THE MODEL: BOX VOLUMES, FOUR 12 AWG WIRES, TWO 12 AWG GROUNDS AND INTERNAL CLAMPS IN EACH BOX.",
          ...lines,
          "A DEVICE STRAP TAKES TWO ALLOWANCES OF THE LARGEST WIRE ON IT. ALL CLAMPS TOGETHER TAKE ONE. UP TO FOUR GROUNDS TAKE ONE.",
          "BOX DEPTH AND DEVICE CLEARANCE (314.24) ARE NOT CHECKED.",
        ].map((text, i) => ({ runs: [{ text: `${i + 1}. ${text}` }] })),
      ],
    },
  ];
}
