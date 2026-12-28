// SPDX-License-Identifier: Apache-2.0
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import type { DwellingVentilationResult } from "@permitzip/bim-pack-mechanical";
import { showcaseTable } from "./showcase-table";

/**
 * M-408: the continuous outdoor airflow ASHRAE 62.2-2022 Section 4.1.1 asks of
 * a two-bedroom apartment and a studio.
 *
 * The apartment is drawn in a copy of the model that is never saved, as M-306's
 * rooms are: whole-building checks read every room, and a home has no place in
 * the campus's loads. It is one space split into two rooms, so the sheet can
 * show that listing the rooms too counts the floor once. The
 * dwelling-ventilation example draws the same one.
 */
const FT = 304.8;
const X0 = 700_000;
const Y0 = 300_000;
const at = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });
const HOME = "m408-apartment";
const ROOMS = ["m408-apartment-west", "m408-apartment-east"] as const;

export const DWELLING_VENTILATION_SHEET = "sheet-m408";
export const DWELLING_VENTILATION_TABLE = "note-m408-airflows";

function apartment(model: ModelState): ModelState {
  const wall = (n: number, start: [number, number], end: [number, number]): Command =>
    ({ type: "create_element", elementId: `m408-wall-${n}`, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(...start), end: at(...end) }, size: { heightMm: 9 * FT, thicknessMm: 152 } });
  const commands: readonly Command[] = [
    wall(1, [0, 0], [40, 0]), wall(2, [40, 0], [40, 26]), wall(3, [40, 26], [0, 26]), wall(4, [0, 26], [0, 0]),
    { type: "place_space_in_walls", spaceId: HOME, levelId: "L1", number: "2A", name: "APARTMENT", seed: at(10, 10) },
    { type: "split_space", spaceId: HOME, childIds: [...ROOMS], line: { start: at(22, -1), end: at(22, 27) } },
  ];
  return commands.reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`Showcase M-408 ${command.type}: ${r.error.message}`);
    return r.model;
  }, model);
}

const twoBedroom = { edition: "2022", unit_system: "ip", bedrooms: 2 } as const;
const CASES = [
  { label: "2A, two bedrooms", inputs: { ...twoBedroom, space_ids: [HOME] } },
  { label: "2A and its two rooms listed", inputs: { ...twoBedroom, space_ids: [HOME, ...ROOMS] } },
  { label: "2A, five people known", inputs: { ...twoBedroom, space_ids: [HOME], occupants: 5 } },
  { label: "2A, metric equation", inputs: { ...twoBedroom, unit_system: "si", space_ids: [HOME] } },
  { label: "Studio, area typed in", inputs: { ...twoBedroom, bedrooms: 0, floor_area_ft2: 450 } },
  { label: "2A, bedrooms not given", inputs: { edition: "2022", unit_system: "ip", space_ids: [HOME] } },
  { label: "2A, infiltration credit", inputs: { ...twoBedroom, space_ids: [HOME], adjustments: ["infiltration_credit"] } },
] as const;

export function dwellingVentilationStudy(saved: ModelState): readonly { readonly label: string; readonly result: DwellingVentilationResult }[] {
  const model = apartment(saved);
  return CASES.map(({ label, inputs }) => {
    const answer = builtinCalcRegistry().run({ calc: "mech.dwelling_ventilation", inputs, model });
    if (!answer.ok) throw new Error(`Showcase M-408 ${label}: ${answer.reason}`);
    return { label, result: answer.run.detail as DwellingVentilationResult };
  });
}

function row(label: string, r: DwellingVentilationResult): string {
  const airflow = r.airflow === null ? (r.status === "unsupported" ? "Not supported" : "Not calculated") : r.airflow.toFixed(1);
  return `${label} | ${r.unitSystem === "si" ? "Metric: m², L/s" : "U.S.: ft², cfm"} | ${r.floorArea?.toFixed(1) ?? "-"} | ${r.bedroomsGiven ?? "not given"} | ${r.people ?? "-"} | ${airflow}`;
}

export function showcaseDwellingVentilationSheet(model: ModelState): readonly Command[] {
  const lines = [
    "EACH BEDROOM COUNT IS TYPED IN. NOTHING IS READ FROM A ROOM'S NAME. A STUDIO COUNTS AS ONE BEDROOM.",
    "APARTMENT 2A IS ONE SPACE WITH TWO ROOMS INSIDE IT. LISTING THE ROOMS TOO COUNTS THE FLOOR ONCE.",
    "THE STANDARD'S U.S. AND METRIC EQUATIONS ARE NOT EXACT CONVERSIONS. EACH ROW USES ONE OF THEM.",
    "THIS IS ONE AIRFLOW, NOT A 62.2 COMPLIANCE CHECK. KITCHEN AND BATHROOM EXHAUST ARE SEPARATE. INFILTRATION AND FILTRATION CREDITS ARE NOT CALCULATED.",
    "THE RULE WAS CROSS-CHECKED WITH ASHRAE'S 62.2-2013 TEXT, ADDENDA AND INTERPRETATIONS. THE 2022 TEXT OF THE SECTION WAS NOT READ. CHECK IT, AND THE EDITION ADOPTED, BEFORE USE.",
    "THE APARTMENT IS DRAWN IN A COPY OF THIS MODEL THAT ISN'T SAVED. RUN THE DWELLING-VENTILATION EXAMPLE TO DRAW IT.",
  ];
  return [
    { type: "create_sheet", sheetId: DWELLING_VENTILATION_SHEET, number: "M-408", name: "WHOLE-DWELLING VENTILATION AIRFLOW", discipline: "mechanical", group: "Mechanical", sortOrder: 419 },
    showcaseTable(DWELLING_VENTILATION_SHEET, DWELLING_VENTILATION_TABLE, 6, 45, 45, 560, "CONTINUOUS OUTDOOR AIRFLOW, ASHRAE 62.2-2022 SECTION 4.1.1, CALCULATED AT SETUP", [
      "Dwelling | Equation and units | Floor area | Bedrooms | People | Airflow",
      ...dwellingVentilationStudy(model).map(({ label, result }) => row(label, result)),
    ]),
    {
      type: "create_text_note", itemId: "note-m408-basis", ownerId: DWELLING_VENTILATION_SHEET, at: { x: 45, y: 170 }, width: 560, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "BASIS AND LIMITS", bold: true }] }, ...lines.map((text, i) => ({ runs: [{ text: `${i + 1}. ${text}` }] }))],
    },
  ];
}
