// SPDX-License-Identifier: Apache-2.0
import type { ClearanceZone, Command, PartConnector, PartTypeDefinition } from "@permitzip/bim-kernel";
import { unitAirPath } from "@permitzip/bim-pack-thermal";

/**
 * M-223: room for the air of screened rooftop equipment. Two roofs, each with
 * a packaged unit and a condensing unit inside a slatted screen.
 *
 * - West, the screen is a closed ring 2 in. off the outdoor air hood. The unit
 *   declares one service zone on another side and the condensing unit none, so
 *   `clearance-intrusion` has nothing to measure at the hood, the coils or the
 *   fans. `equipment-air-clearance-missing` says so for both.
 * - East, the same units declare those zones, and the screen stands clear of
 *   them with a way in. Neither check reports anything.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 560_000;
const EAST_FT = 52;
/** The Showcase's roof level. */
const ROOF_FT = 22;
/** The hood's outer face from the unit's insertion point. */
const HOOD_IN = 49.5;
const SCREEN_IN = 2;

export const EQUIPMENT_AIR_SHEET = "sheet-m223-equipment-air";
export const EQUIPMENT_AIR_VIEW = "view-m223-equipment-air";
export const EQUIPMENT_AIR_SECTION = "view-m223-equipment-air-section";
export const EQUIPMENT_AIR_GROUP = "group-m223-equipment-air";
const SCREENS = ["w1", "w2", "w3", "w4", "e1", "e2", "e3", "e4", "e5"].map((s) => `m223-screen-${s}`);
export const EQUIPMENT_AIR_IDS = {
  decks: ["m223-deck-w", "m223-deck-e"],
  screens: SCREENS,
  /** The units with no clearance declared for their air, then the same units with it. */
  found: ["m223-unit-w", "m223-cu-w"],
  fixed: ["m223-unit-e", "m223-cu-e"],
} as const;
/** The sheet's units, which the building's own schematics leave out. */
export const EQUIPMENT_AIR_UNITS: readonly string[] = [...EQUIPMENT_AIR_IDS.found, ...EQUIPMENT_AIR_IDS.fixed];

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const zone = (id: string, name: string, face: ClearanceZone["face"], depthIn: number, purpose = "mechanical.airflow"): ClearanceZone => ({ id, name, purpose, face, depth: depthIn * IN });
const duct = (id: string, systemKind: PartConnector["systemKind"], flowDirection: "in" | "out", xIn: number, rest: Partial<PartConnector> = {}): PartConnector => ({
  id, label: id, domain: "duct", systemKind, flowDirection, position: [xIn * IN, 0, 0], direction: [0, 0, -1], shape: "rect", width: 26 * IN, height: 8 * IN, endType: "mechanical.flanged", ...rest,
});
const line = (id: string, boreIn: number, yIn: number, flowDirection: "in" | "out"): PartConnector => ({
  id, label: id, domain: "pipe", systemKind: "refrigerant", shape: "round", diameter: boreIn * IN, position: [-15 * IN, yIn * IN, 14 * IN], direction: [-1, 0, 0], flowDirection,
});
const type = (familyName: string, typeName: string, rest: Pick<PartTypeDefinition, "geometry" | "connectors" | "symbol"> & Partial<PartTypeDefinition>): PartTypeDefinition => ({
  familyName, typeName, category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase" }, ...rest,
});

const packaged = (typeName: string, clearances: ClearanceZone[]): PartTypeDefinition => type("Packaged unit with an economizer hood (M-223 demo)", typeName, {
  geometry: [
    { kind: "box", center: [0, 0, 21 * IN], size: [75 * IN, 47 * IN, 42 * IN] },
    { kind: "cylinder", center: [-18 * IN, 0, 43 * IN], radius: 13 * IN, height: 2 * IN, axis: "z" },
    { kind: "box", center: [43.5 * IN, 0, 27 * IN], size: [12 * IN, 36 * IN, 18 * IN] },
  ],
  symbol: [
    { kind: "rect", center: [0, 0], size: [75 * IN, 47 * IN], fill: "mask", pen: "medium" },
    { kind: "circle", center: [-18 * IN, 0], radius: 13 * IN, pen: "thin" },
    { kind: "rect", center: [43.5 * IN, 0], size: [12 * IN, 36 * IN], fill: "mask", pen: "thin" },
  ],
  connectors: [
    duct("supply", "supply_air", "out", -18), duct("return", "return_air", "in", 15),
    duct("outdoor", "outside_air", "in", 43.5, { position: [43.5 * IN, 0, 18 * IN], width: 10 * IN, height: 34 * IN, openAsDesigned: true, endType: "mechanical.atmosphere" }),
  ],
  clearances,
  ...unitAirPath({ fan: "draw_through", economizer: true, connectors: { supply: "supply", return: "return", outdoor: "outdoor" } }),
});
const condensing = (typeName: string, clearances: ClearanceZone[]): PartTypeDefinition => type("Condensing unit with vertical discharge (M-223 demo)", typeName, {
  geometry: [{ kind: "box", center: [0, 0, 15 * IN], size: [30 * IN, 30 * IN, 30 * IN] }, { kind: "cylinder", center: [0, 0, 31 * IN], radius: 11 * IN, height: 2 * IN, axis: "z" }],
  symbol: [{ kind: "rect", center: [0, 0], size: [30 * IN, 30 * IN], fill: "mask", pen: "medium" }, { kind: "circle", center: [0, 0], radius: 11 * IN, pen: "thin" }],
  // Vapor returns in the larger line and liquid leaves in the smaller, so this end condenses.
  connectors: [line("suction", 0.625, 4, "in"), line("liquid", 0.375, -4, "out")],
  clearances,
});

const SERVICE = zone("service", "Service side", "right", 36, "service_access");

export function showcaseEquipmentAir(): readonly Command[] {
  const groupId = EQUIPMENT_AIR_GROUP, sheetId = EQUIPMENT_AIR_SHEET, viewId = EQUIPMENT_AIR_VIEW;
  const [deckW, deckE] = EQUIPMENT_AIR_IDS.decks;
  const [unitW, cuW] = EQUIPMENT_AIR_IDS.found;
  const [unitE, cuE] = EQUIPMENT_AIR_IDS.fixed;
  const deck = (elementId: string, xFt: number): Command => ({
    type: "create_element", kind: "slab", elementId, levelId: "ROOF", typeId: "type-slab-concrete", size: { thicknessMm: Math.round(6 * IN) },
    placement: { kind: "area", outline: [at(xFt - 24, -13), at(xFt + 14, -13), at(xFt + 14, 13), at(xFt - 24, 13)] },
  });
  const place = (partId: string, mark: string, partType: PartTypeDefinition, xFt: number, slab: string): Command => ({
    type: "place_part", partId, typeId: `showcase:${partId}@1`, partType, levelId: "ROOF", position: at(xFt, 0), mark, host: { kind: "slab", elementId: slab },
  });
  const screens = (ids: readonly string[], corners: readonly (readonly [number, number])[]): Command[] => ids.map((elementId, i): Command => {
    const [a, b] = [corners[i] ?? ([0, 0] as const), corners[i + 1] ?? ([0, 0] as const)];
    return {
      type: "create_element", kind: "wall", elementId, levelId: "ROOF", placement: { kind: "line", start: at(...a), end: at(...b) },
      size: { thicknessMm: Math.round(2 * IN), heightMm: Math.round(6 * FT) },
    };
  });
  // Its middle is half the screen's thickness past the gap.
  const west = (HOOD_IN + SCREEN_IN + 1) / 12;
  const e = EAST_FT;
  const words = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  const plan = (text: string, xFt: number, itemId: string): Command => ({ type: "add_drawing_item", itemId, ownerId: viewId, shape: "text", points: [at(xFt, 11)], text, textSize: 3 });
  return [
    deck(deckW, 0),
    deck(deckE, e),
    place(unitW, "M223-1", packaged("Service zone only", [SERVICE]), 0, deckW),
    place(cuW, "M223-2", condensing("No zones", []), -14, deckW),
    place(unitE, "M223-3", packaged("Hood, coil and fan zones", [SERVICE, zone("hood", "Outdoor air hood", "front", 36), zone("coil", "Condenser coil", "back", 36), zone("fan", "Condenser fan", "top", 72)]), e, deckE),
    place(cuE, "M223-4", condensing("Coil and fan zones", [zone("coil", "Condenser coil", "back", 18), zone("fan", "Condenser fan", "top", 60)]), e - 14, deckE),
    ...screens(SCREENS.slice(0, 4), [[-20, -8], [west, -8], [west, 8], [-20, 8], [-20, -8]]),
    // The gap of 4 ft in the south side is the way in.
    ...screens(SCREENS.slice(4), [[e - 4, -10], [e + 10, -10], [e + 10, 10], [e - 20, 10], [e - 20, -10], [e - 8, -10]]),
    { type: "create_group", groupId, name: "M-223 Equipment Air", description: "Screened rooftop equipment with and without clearances for its air; shown only on M-223.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(EQUIPMENT_AIR_IDS).flat() },
    {
      type: "create_view", viewId, name: "Screened Rooftop Equipment", viewType: "floor_plan", crop: { min: at(-26, -15), max: at(e + 16, 15) },
      props: { level: "Roof", discipline: "mechanical", scale: 48, groupDisplay: { [groupId]: "show" }, showClearanceLabels: false },
    },
    {
      // West to east in front of the units, looking north: the hood's height beside the screen on each roof.
      type: "create_view", viewId: EQUIPMENT_AIR_SECTION, name: "Hoods and Screens, Looking North", viewType: "section",
      crop: { min: { x: 0, y: (ROOF_FT - 1) * FT }, max: { x: (e + 42) * FT, y: (ROOF_FT + 8) * FT } },
      props: { discipline: "mechanical", scale: 48, groupDisplay: { [groupId]: "show" }, showClearanceLabels: false, section: { start: at(-26, -4), end: at(e + 16, -4), depthMm: 7 * FT, direction: 1, referencingViewId: viewId, showInDisciplines: ["mechanical"] } },
    },
    plan("CLOSED SCREEN, AIR ZONES MISSING", -5, "text-m223-west"),
    plan("SCREEN SET BACK, AIR ZONES DECLARED", e - 5, "text-m223-east"),
    ...([[unitW, 0], [cuW, -14], [unitE, e], [cuE, e - 14]] as const).map(([elementId, x]): Command => ({
      type: "add_drawing_item", itemId: `tag-${elementId}`, ownerId: viewId, shape: "tag", points: [at(x, 5)], tag: { elementId, template: "equipment", leader: true },
    })),
    { type: "create_sheet", sheetId, number: "M-223", name: "ROOM FOR EQUIPMENT AIR", discipline: "mechanical", group: "Mechanical", sortOrder: 223 },
    { type: "place_viewport", viewportId: "vp-m223-equipment-air", sheetId, viewId, center: { x: 400, y: 440 } },
    { type: "place_viewport", viewportId: "vp-m223-equipment-air-section", sheetId, viewId: EQUIPMENT_AIR_SECTION, center: { x: 400, y: 270 } },
    {
      type: "create_text_note", itemId: "note-m223-equipment-air", ownerId: sheetId, at: { x: 50, y: 60 }, width: 600, textSize: 3,
      paragraphs: [
        { runs: [{ text: "ROOM FOR EQUIPMENT AIR", bold: true, size: 4.5 }] },
        words("M223-1   WARNING   ITS HOOD IS 2 IN. FROM THE SCREEN. THE ONLY ZONE IT DECLARES IS THE SERVICE SIDE, WHICH IS CLEAR."),
        words("M223-2   WARNING   DECLARES NO ZONE FOR ITS COIL OR ITS FAN."),
        words("M223-3, M223-4   CLEAR   THE SAME UNITS WITH THOSE ZONES, AND A SCREEN THAT STANDS OUTSIDE THEM."),
        words("COORDINATION CHECK", true),
        words("The clearance check measures only the zones a unit declares. equipment-air-clearance-missing reports a unit that takes in outdoor air or rejects heat and declares none there. Equipment that is hung, or whose type doesn't say how it breathes, is counted as not checked."),
        words("Depths here are sample values. Use the manufacturer's. Neither check looks for a way in on foot, so look for a gate in every screen."),
        words("The BIMScript example equipment-air-clearance finds a unit like M223-1, adds its zones and then finds the screen."),
      ],
    },
  ];
}
