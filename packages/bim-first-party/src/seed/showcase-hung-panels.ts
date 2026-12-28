// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * M-318: ceiling panels hung on their own wires, and the 6 in. of wiring space
 * each keeps clear above it (`clearance-intrusion`). The wires are marked
 * `support: true`, so the space starts at the housing and not at the wire tops
 * 10 ft over it, where the purlins are:
 *
 * - CP-1 has two purlins at its wire tops. Clear.
 * - CP-2 has the purlins and a duct 2 in. above its housing. Reported.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 528_000;
const PITCH_FT = 10;
/** The housing's underside, and its depth. */
const PANEL_FT = 9;
const HOUSING_IN = 3;
const WIRE_FT = 10;
/** A W8x10. */
const PURLIN_IN = { width: 3.94, depth: 7.89 };
const DUCT_IN = { width: 12, height: 10, gap: 2 };

export const HUNG_PANELS_SHEET = "sheet-m318-panels";
export const HUNG_PANELS_GROUP = "group-m318-panels";
/** A run with no equipment, kept off the building's air schematics. */
export const HUNG_PANELS_SYSTEM = "sys-m318-sa";
export const HUNG_PANELS_SECTION = "view-m318-section";
export const HUNG_PANELS_PLAN = "view-m318-plan";
const TYPE = "example.hung-panel.24x48";
const PANELS = ["m318-panel-1", "m318-panel-2"] as const;
const PURLINS = ["m318-purlin-1a", "m318-purlin-1b", "m318-purlin-2a", "m318-purlin-2b"] as const;
const DUCT = "m318-duct-s1";
export const HUNG_PANELS_IDS: { readonly panels: readonly string[]; readonly purlins: readonly string[]; readonly duct: string } = { panels: PANELS, purlins: PURLINS, duct: DUCT };

const mm = (inches: number) => Math.round(inches * IN * 100) / 100;
const at = (xFt: number, yFt = 0) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

/** A 24 x 48 in. housing on four wires whose height is a parameter. */
const panelType: PartTypeDefinition = {
  familyName: "Lay-in ceiling panel",
  typeName: "24 x 48",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [{ name: "wire", label: "Wire height", kind: "length", unit: "mm", default: 1219.2, min: 0 }],
  geometry: [
    { kind: "box", center: [0, 0, mm(HOUSING_IN / 2)], size: [mm(48), mm(24), mm(HOUSING_IN)] },
    ...[-22, 22].flatMap((x) => [-10, 10].map((y) => ({
      kind: "cylinder" as const, axis: "z" as const, center: [mm(x), mm(y), { param: "wire", scale: 0.5, add: mm(HOUSING_IN) }] as [number, number, { param: string; scale: number; add: number }],
      radius: mm(0.125), height: { param: "wire" }, support: true,
    }))),
  ],
  symbol: [{ kind: "rect", center: [0, 0], size: [mm(48), mm(24)] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "showcase" },
  connectors: [],
  clearances: [{ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: mm(6) }],
};

export function showcaseHungPanels(): readonly Command[] {
  const groupId = HUNG_PANELS_GROUP, sheetId = HUNG_PANELS_SHEET;
  const housingTopFt = PANEL_FT + HOUSING_IN / 12;
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    { type: "save_part_types", label: "Hung ceiling panel", types: [{ typeId: TYPE, definition: panelType }] },
    ...PANELS.map((partId, i): Command => ({
      type: "place_part", partId, typeId: TYPE, levelId: "L1", position: at(i * PITCH_FT), offsetMm: Math.round(PANEL_FT * FT), mark: `CP-${i + 1}`, values: { wire: WIRE_FT * FT },
    })),
    // Undersides at the wire tops.
    ...PURLINS.map((elementId, i): Command => {
      const x = Math.floor(i / 2) * PITCH_FT + (i % 2 ? 22 : -22) / 12;
      return {
        type: "create_element", elementId, kind: "beam", classId: "struct.beam_steel", levelId: "L1", placement: { kind: "line", start: at(x, -4), end: at(x, 4) },
        size: { widthMm: mm(PURLIN_IN.width), depthMm: mm(PURLIN_IN.depth) }, baseOffsetMm: Math.ceil((housingTopFt + WIRE_FT + PURLIN_IN.depth / 12) * FT),
        label: "W8x10", values: { mark: `PUR-${i + 1}`, "struct.section": "W8x10" },
      };
    }),
    {
      type: "route_run", idPrefix: "m318-duct", levelId: "L1", domain: "duct", size: { shape: "rect", width: Math.round(DUCT_IN.width * IN), height: Math.round(DUCT_IN.height * IN) },
      elevationMm: Math.round((housingTopFt + (DUCT_IN.gap + DUCT_IN.height / 2) / 12) * FT), system: { id: HUNG_PANELS_SYSTEM, kind: "supply_air", name: "M-318 supply" },
      points: [at(PITCH_FT - 4), at(PITCH_FT + 4)],
    },
    { type: "create_group", groupId, name: "M-318 Hung Panels", description: "Ceiling panels on their own hanger wires, with the space above them measured from the housing; shown only on M-318.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: [...PANELS, ...PURLINS, DUCT] },
    // Along both panels, in front of their near wires, looking north.
    {
      type: "create_view", viewId: HUNG_PANELS_SECTION, name: "Section at the Panels", viewType: "section",
      crop: { min: { x: 0, y: 8 * FT }, max: { x: (PITCH_FT + 11) * FT, y: 21 * FT } },
      props: { scale: 16, discipline: "mechanical", groupDisplay: { [groupId]: "show" }, section: { start: at(-5, -2), end: at(PITCH_FT + 5, -2), depthMm: Math.round(4 * FT), direction: 1 } },
    },
    {
      type: "create_view", viewId: HUNG_PANELS_PLAN, name: "Panels, Plan", viewType: "floor_plan", crop: { min: at(-5, -3), max: at(PITCH_FT + 5, 3) },
      props: { level: "Level 1", scale: 16, cutHeightMm: Math.round(12 * FT), discipline: "mechanical", groupDisplay: { [groupId]: "show" } },
    },
    ...PANELS.map((_, i): Command => ({
      type: "add_drawing_item", itemId: `tag-m318-section-${i + 1}`, ownerId: HUNG_PANELS_SECTION, shape: "text", points: [{ x: (i * PITCH_FT + 5) * FT, y: 8.4 * FT }], text: `CP-${i + 1}`, textSize: 2.6,
    })),
    { type: "create_sheet", sheetId, number: "M-318", name: "PANELS HUNG ON WIRES", discipline: "mechanical", group: "Mechanical", sortOrder: 318 },
    { type: "place_viewport", viewportId: "vp-m318-section", sheetId, viewId: HUNG_PANELS_SECTION, center: { x: 240, y: 170 } },
    { type: "place_viewport", viewportId: "vp-m318-plan", sheetId, viewId: HUNG_PANELS_PLAN, center: { x: 230, y: 420 } },
    {
      type: "create_text_note", itemId: "note-m318-panels", ownerId: sheetId, at: { x: 480, y: 60 }, width: 280, textSize: 3,
      paragraphs: [
        { runs: [{ text: "PANELS HUNG ON WIRES", bold: true, size: 4.5 }] },
        line("CP-1   CLEAR   THE PURLINS ARE 10 FT ABOVE ITS HOUSING, AT THE WIRE TOPS."),
        line("CP-2   WARNING   THE DUCT IS 2 IN. ABOVE ITS HOUSING."),
        line("COORDINATION CHECK", true),
        line("Each panel keeps 6 in. clear above it for wiring, drawn dashed in the section. In plan it has the panel's own outline. Its wires are part of the panel and are marked as supports, so the space starts at the housing. Without the mark it would start at the wire tops and report the purlins."),
        line("The BIMScript example hung-panel-clearance builds a panel like these."),
      ],
    },
  ];
}
