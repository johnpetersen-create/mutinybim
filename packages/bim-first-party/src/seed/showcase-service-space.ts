// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type ClearanceZone, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * M-321: room to service equipment above a ceiling. Four bays of flat trusses
 * 24 in. on center, each with one 18 in. wide air handler, and what
 * `equipment-service-space` says of each:
 *
 * - Bay 1: AHU-1 is slid up between two trusses and states no service side.
 *   Nothing 30 in. wide is clear beside it or below it. Reported.
 * - Bay 2: the same unit hung under the trusses. Clear.
 * - Bay 3: AHU-3 states 36 in. of filter access below it, and a gypsum
 *   ceiling cuts through that. Reported.
 * - Bay 4: the same, with an access opening left in the ceiling. Clear.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 560_000;
const BAY_FT = 10;
const PITCH_FT = 13;
const DEPTH_FT = 12;
const TRUSS_BOTTOM_FT = 9;
const TRUSS_DEPTH_FT = 2.5;
const UNIT = { width: 1.5, length: 4, height: 1.5 } as const;
const UP_FT = TRUSS_BOTTOM_FT + 0.5;
const HUNG_FT = TRUSS_BOTTOM_FT - UNIT.height - 0.5;
const CEILING_FT = 8;
/** The access opening's half width, ft: 24 in. by 48 in. under the unit. */
const HATCH = { x: 1, y: 2 } as const;

export const SERVICE_SPACE_SHEET = "sheet-m321-service-space";
export const SERVICE_SPACE_GROUP = "group-m321-service-space";
export const SERVICE_SPACE_IDS = {
  units: ["m321-ahu-1", "m321-ahu-2", "m321-ahu-3", "m321-ahu-4"],
  ceilings: ["m321-ceiling-3", "m321-ceiling-4"],
  trusses: [0, 1, 2, 3].flatMap((bay) => [0, 1, 2, 3, 4].map((i) => `m321-truss-${bay + 1}-${i + 1}`)),
} as const;
/** What the check reports on the sheet, as sorted element ids. */
export const SERVICE_SPACE_FINDINGS: readonly (readonly string[])[] = [["m321-ahu-1"], ["m321-ahu-3", "m321-ceiling-3"]];

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const box = (center: [number, number, number], size: [number, number, number]) => ({ kind: "box" as const, center, size });

/** A parallel-chord truss along y, its bottom at the part's own elevation. */
function trussType(): PartTypeDefinition {
  const length = DEPTH_FT * FT, depth = TRUSS_DEPTH_FT * FT, width = 1.5 * IN, chord = 3.5 * IN, webs = 6;
  return {
    familyName: "Showcase flat truss", typeName: `${DEPTH_FT} ft`, category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [
      box([0, 0, chord / 2], [width, length, chord]),
      box([0, 0, depth - chord / 2], [width, length, chord]),
      ...Array.from({ length: webs + 1 }, (_, i) => box([0, -length / 2 + chord / 2 + (i * (length - chord)) / webs, depth / 2], [width, chord, depth - 2 * chord])),
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [width, length] }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

function unitType(clearances?: ClearanceZone[]): PartTypeDefinition {
  const size: [number, number, number] = [UNIT.width * FT, UNIT.length * FT, UNIT.height * FT];
  return {
    familyName: "Showcase horizontal air handler", typeName: clearances ? "Filter access below" : "No service side stated", category: "mechanical_equipment",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [box([0, 0, size[2] / 2], size)],
    symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
    ...(clearances ? { clearances } : {}),
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

export function showcaseServiceSpace(): readonly Command[] {
  const ids = SERVICE_SPACE_IDS, groupId = SERVICE_SPACE_GROUP, sheetId = SERVICE_SPACE_SHEET;
  const planId = "view-m321-plan", sectionId = "view-m321-section", threeDId = "view-m321-3d";
  const bay = (i: number) => i * PITCH_FT;
  const middle = (i: number) => bay(i) + BAY_FT / 2 - 1;
  const end = bay(3) + BAY_FT;
  const plain = unitType();
  const stated = unitType([{ id: "filter", name: "Filter access", purpose: "service_access", face: "bottom", depth: 36 * IN }]);
  const unit = (i: number, heightFt: number, partType: PartTypeDefinition, typeId: string): Command => ({
    type: "place_part", partId: ids.units[i] ?? "", typeId, partType, levelId: "L1", position: at(middle(i), DEPTH_FT / 2), offsetMm: Math.round(heightFt * FT), mark: `AHU-${i + 1}`,
  });
  const hatch = rect(middle(3) - HATCH.x, DEPTH_FT / 2 - HATCH.y, middle(3) + HATCH.x, DEPTH_FT / 2 + HATCH.y);
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  /** Section coordinates: the cut starts 3 ft before bay 1. */
  const cut = (xFt: number, yFt: number) => ({ x: (xFt + 3) * FT, y: yFt * FT });
  const ceilingLine = (id: string, from: number, to: number): Command => ({ type: "add_drawing_item", itemId: id, ownerId: sectionId, shape: "line", points: [cut(from, CEILING_FT), cut(to, CEILING_FT)], lineStyle: { weight: "heavy" } });
  const label = (id: string, text: string, xFt: number, yFt: number): Command => ({ type: "add_drawing_item", itemId: id, ownerId: sectionId, shape: "text", points: [cut(xFt, yFt)], text, textSize: 2.4 });
  return [
    ...ids.trusses.map((id, k): Command => ({
      type: "place_part", partId: id, typeId: "showcase.service-truss", partType: trussType(), levelId: "L1",
      position: at(bay(Math.floor(k / 5)) + 1 + (k % 5) * 2, DEPTH_FT / 2), offsetMm: Math.round(TRUSS_BOTTOM_FT * FT),
    })),
    unit(0, UP_FT, plain, "showcase.service-ahu"),
    unit(1, HUNG_FT, plain, "showcase.service-ahu"),
    unit(2, UP_FT, stated, "showcase.service-ahu-below"),
    unit(3, UP_FT, stated, "showcase.service-ahu-below"),
    {
      type: "create_ceiling",
      ceilings: ids.ceilings.map((ceilingId, i) => ({
        ceilingId, levelId: "L1", form: "flat" as const, heightMm: CEILING_FT * FT, outline: rect(bay(i + 2), 0, bay(i + 2) + BAY_FT, DEPTH_FT), ...(i === 1 ? { holes: [hatch] } : {}),
      })),
    },
    { type: "set_element_values", elementIds: [...ids.ceilings], values: { "material.id": "architecture.gypsum_partition" } },
    { type: "create_group", groupId, name: "M-321 Service Space", description: "Air handlers among trusses and over ceilings, checked for room to service them; shown only on M-321.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    {
      type: "create_view", viewId: planId, name: "Service Space Plan", viewType: "floor_plan", crop: { min: at(-3, -2), max: at(end + 3, DEPTH_FT + 2) },
      props: { level: "Level 1", scale: 48, discipline: "mechanical", groupDisplay: { [groupId]: "show" } },
    },
    // Across the trusses, through all four units, looking north.
    {
      type: "create_view", viewId: sectionId, name: "Service Space Section", viewType: "section", crop: { min: { x: 0, y: 3 * FT }, max: { x: (end + 6) * FT, y: 14 * FT } },
      props: { scale: 48, discipline: "mechanical", groupDisplay: { [groupId]: "show" }, section: { start: at(-3, DEPTH_FT / 2 - 0.5), end: at(end + 3, DEPTH_FT / 2 - 0.5), depthMm: Math.round(4 * FT), direction: 1 } },
    },
    // A section draws no ceiling outside a room, so mark each one at its own height, open at the access opening.
    ceilingLine("line-m321-ceiling-3", bay(2), bay(2) + BAY_FT),
    ceilingLine("line-m321-ceiling-4a", bay(3), middle(3) - HATCH.x),
    ceilingLine("line-m321-ceiling-4b", middle(3) + HATCH.x, bay(3) + BAY_FT),
    ...ids.units.map((_, i) => label(`tag-m321-ahu-${i + 1}`, `AHU-${i + 1}`, middle(i) - 0.9, 12.2)),
    label("tag-m321-gyp-3", "GYPSUM CEILING", bay(2) + 0.2, 7.2),
    label("tag-m321-gyp-4", "ACCESS OPENING", bay(3) + 1.6, 7.2),
    {
      type: "create_view", viewId: threeDId, name: "Service Space, 3D", viewType: "three_d", crop: { min: at(-3, -3), max: at(end + 3, DEPTH_FT + 3) },
      props: { scale: 64, groupDisplay: { [groupId]: "show" } },
    },
    { type: "set_3d_crop_box", viewId: threeDId, box: { center: { ...at(end / 2, DEPTH_FT / 2), z: 9 * FT }, halfSize: { x: (end / 2 + 2) * FT, y: 8 * FT, z: 5 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId, number: "M-321", name: "ROOM TO SERVICE EQUIPMENT", discipline: "mechanical", group: "Mechanical", sortOrder: 320 },
    { type: "place_viewport", viewportId: "vp-m321-section", sheetId, viewId: sectionId, center: { x: 290, y: 110 } },
    { type: "place_viewport", viewportId: "vp-m321-plan", sheetId, viewId: planId, center: { x: 290, y: 255 } },
    { type: "place_viewport", viewportId: "vp-m321-3d", sheetId, viewId: threeDId, center: { x: 290, y: 430 } },
    {
      type: "create_text_note", itemId: "note-m321-service", ownerId: sheetId, at: { x: 590, y: 215 }, width: 195, textSize: 3,
      paragraphs: [
        { runs: [{ text: "ROOM TO SERVICE EQUIPMENT", bold: true, size: 4.5 }] },
        { runs: measuredRuns`Read the four bays from left to right in section. The trusses are ${{ sizeMm: 24 * IN }} on center and each air handler is ${{ sizeMm: 18 * IN }} wide.` },
        { runs: measuredRuns`BAY 1   WARNING   AHU-1 FITS BETWEEN THE TRUSSES, WITH NO ${{ sizeMm: 30 * IN }} x ${{ sizeMm: 30 * IN }} SPACE BESIDE IT OR BELOW IT.` },
        line("BAY 2   CLEAR   AHU-2, THE SAME UNIT, HANGS UNDER THE TRUSSES."),
        line("BAY 3   WARNING   A GYPSUM CEILING CUTS THROUGH THE FILTER ACCESS AHU-3 STATES BELOW IT."),
        line("BAY 4   CLEAR   THE CEILING UNDER AHU-4 HAS AN ACCESS OPENING."),
        line("COORDINATION CHECK", true),
        { runs: measuredRuns`equipment-service-space looks for one clear side on equipment that states no service access. The ${{ sizeMm: 30 * IN }} depth and width follow IMC 306.1 and can be changed for the project. A lay-in tile ceiling counts as open.` },
        line("It does not check the way to the equipment or whether it can be taken out. The BIMScript example equipment-service-space finds and fixes both problems."),
      ],
    },
  ];
}
