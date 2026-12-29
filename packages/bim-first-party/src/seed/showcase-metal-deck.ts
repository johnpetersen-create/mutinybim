// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-658: bare steel deck as its own element, on a roof bay and on an entry canopy, with what carries it.
 *
 * Each deck spans left to right between beams. The roof bay's middle beam frames into two girders, which bear on
 * columns on pad footings; the canopy bears on two beams on four columns. Weights, the allowable load and the span are
 * invented and entered on the deck as an engineer would enter them from a maker's table. Wind uplift and diaphragm
 * shear are not checked. Synthetic, far outside the campus, in its own group shown only on S-658.
 */

const FT = 304.8;
const IN = 25.4;
/** Level 2, where both decks and their beams are. */
const DECK_TOP = Math.round(12 * FT);
const X0 = 1_020_000;
const Y0 = 1_020_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

export const METAL_DECK_GROUP = "group-s658-metal-deck";
export const METAL_DECK_SHEET = "sheet-s658";
export const METAL_DECKS = { roof: "s658-deck-roof", canopy: "s658-deck-canopy" } as const;
export const METAL_DECK_VIEWS = { plan: "view-s658-plan", iso: "view-s658-3d", section: "view-s658-section" } as const;

const VALUES = {
  "struct.occupancy": "struct.roof_ordinary", "struct.deck_profile": "1.5B", "struct.deck_gauge": "22", "struct.deck_self_weight": 2,
  "struct.deck_superimposed_dead": 8, "struct.deck_allowable_load": 40, "struct.deck_max_span": 10 * FT, "struct.deck_capacity_source": "Synthetic table stated for this sheet",
};

export function showcaseMetalDeck(): readonly Command[] {
  const members: Command[] = [];
  const ids: string[] = Object.values(METAL_DECKS);
  const column = (id: string, x: number, y: number): void => {
    members.push(
      { type: "create_element", elementId: `${id}-f`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: at(x, y) }, baseOffsetMm: 0, size: { widthMm: Math.round(5 * FT), depthMm: Math.round(5 * FT) }, typeId: "type-ftg-5x5", values: {} },
      { type: "create_element", elementId: id, levelId: "L1", kind: "column", classId: "struct.column_steel", material: "steel", placement: { kind: "point", position: at(x, y) }, size: { widthMm: 8 * IN, depthMm: 8 * IN }, topLevelId: "L2", topOffsetMm: 0, values: { "struct.section": "W8X31" } },
    );
    ids.push(`${id}-f`, id);
  };
  const beam = (id: string, mark: string, section: string, from: [number, number], to: [number, number], supports: Record<string, string> = {}): void => {
    members.push({ type: "create_element", elementId: id, levelId: "L2", kind: "beam", classId: "struct.beam_steel", label: section, placement: { kind: "line", start: at(...from), end: at(...to) }, values: { mark, "struct.section": section, ...supports } });
    ids.push(id);
  };
  const deck = (elementId: string, x0: number, y0: number, x1: number, y1: number): void => {
    members.push({ type: "create_element", elementId, levelId: "L2", kind: "slab", classId: "struct.metal_deck", placement: { kind: "area", outline: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], spanDirectionDeg: 0 }, size: { thicknessMm: 1.5 * IN }, values: VALUES });
  };
  ([[0, 0], [20, 0], [0, 20], [20, 20]] as const).forEach(([x, y], i) => column(`s658-c${i + 1}`, x, y));
  beam("s658-g1", "G-1", "W12X26", [0, 0], [20, 0]);
  beam("s658-g2", "G-1", "W12X26", [0, 20], [20, 20]);
  beam("s658-b1", "B-1", "W10X33", [0, 0], [0, 20]);
  beam("s658-b2", "B-2", "W10X33", [10, 0], [10, 20], { "struct.start_support": "s658-g1", "struct.end_support": "s658-g2" });
  beam("s658-b3", "B-1", "W10X33", [20, 0], [20, 20]);
  deck(METAL_DECKS.roof, 0, 0, 20, 20);
  ([[32, 2], [42, 2], [32, 18], [42, 18]] as const).forEach(([x, y], i) => column(`s658-c${i + 5}`, x, y));
  // Use the same catalogue section as the columns so the canopy includes the beams' own weight.
  beam("s658-b4", "B-3", "W8X31", [32, 2], [32, 18]);
  beam("s658-b5", "B-3", "W8X31", [42, 2], [42, 18]);
  deck(METAL_DECKS.canopy, 32, 2, 42, 18);
  const show = { [METAL_DECK_GROUP]: "show" as const };
  return [
    ...members,
    { type: "create_group", groupId: METAL_DECK_GROUP, name: "S-658 Metal deck", description: "Bare steel deck on a roof bay and a canopy, shown only on S-658.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: METAL_DECK_GROUP },
    { type: "create_view", viewId: METAL_DECK_VIEWS.plan, name: "Metal deck framing plan", viewType: "floor_plan", crop: { min: at(-4, -4), max: at(52, 24) }, props: { level: "Level 2", scale: 48, discipline: "structure", groupDisplay: show } },
    // The crop box holds the 3D view to these two decks and what carries them.
    { type: "create_view", viewId: METAL_DECK_VIEWS.iso, name: "Metal deck roof bay and canopy", viewType: "three_d", crop: { min: at(-4, -4), max: at(52, 24) }, props: { discipline: "structure", scale: 96, groupDisplay: show } },
    { type: "set_3d_crop_box", viewId: METAL_DECK_VIEWS.iso, box: { center: { ...at(24, 10), z: 7 * FT }, halfSize: { x: 27 * FT, y: 14 * FT, z: 10 * FT }, rotationDeg: 0 } },
    // Three feet cut across the ribs, so the sheet's folds show.
    { type: "create_view", viewId: METAL_DECK_VIEWS.section, name: "1.5B deck profile", viewType: "section", crop: { min: { x: 0, y: DECK_TOP - 0.5 * FT }, max: { x: 3 * FT, y: DECK_TOP + 0.25 * FT } }, props: { scale: 8, discipline: "structure", groupDisplay: show, section: { start: at(5, 8), end: at(5, 11), depthMm: 0.5 * FT, direction: 1, showInDisciplines: ["documentation"] } } },
    { type: "create_sheet", sheetId: METAL_DECK_SHEET, number: "S-658", name: "STEEL ROOF DECK", discipline: "structure", group: "Structural", sortOrder: 398 },
    { type: "place_viewport", viewportId: "vp-s658-plan", sheetId: METAL_DECK_SHEET, viewId: METAL_DECK_VIEWS.plan, center: { x: 340, y: 160 } },
    { type: "place_viewport", viewportId: "vp-s658-3d", sheetId: METAL_DECK_SHEET, viewId: METAL_DECK_VIEWS.iso, center: { x: 340, y: 390 } },
    { type: "place_viewport", viewportId: "vp-s658-section", sheetId: METAL_DECK_SHEET, viewId: METAL_DECK_VIEWS.section, center: { x: 640, y: 160 } },
    {
      type: "create_text_note", itemId: "note-s658-basis", ownerId: METAL_DECK_SHEET, at: { x: 560, y: 390 }, width: 180, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "STEEL DECK BASIS", bold: true }] },
        { runs: [{ text: "1. THE DECK IS ITS OWN ELEMENT, NOT A SLAB. ITS LOAD GOES TO THE BEAMS, THEN THE GIRDERS, COLUMNS AND FOOTINGS." }] },
        { runs: [{ text: "2. THE 1.5B SECTION IS A NOMINAL SHAPE, NOT A MAKER'S DRAWING. DECK WEIGHT, ALLOWABLE LOAD AND SPAN ARE INVENTED VALUES ENTERED ON THE DECK. WIND UPLIFT AND DIAPHRAGM SHEAR ARE NOT CHECKED." }] },
      ],
    },
  ];
}
