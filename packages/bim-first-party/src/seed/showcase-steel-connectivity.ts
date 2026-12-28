// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * S-602: conceptual steel on its analytical centerlines. Every member states
 * only `material.id: "steel"` (no catalogue section, no steel class). The
 * girders and filler beam stop short of their supports' faces, as steel does
 * for a shear tab or angles, and the short beam past C-4 is a cantilever said
 * to be free. `checks.clashReport({ types: ["structure"] })` reports nothing:
 * no precast bearing length on steel, and every other end reaches a support's
 * centerline (`struct.steel_connectivity`) or meets it through a clip. SB-3
 * stops 4 in. short of both girders and is held by clips CL-1 and CL-2. Girt
 * GT-1 runs along wall W-1, which stops between columns SC-1 and SC-3, and
 * across the outside of both columns. The steel-connectivity-check
 * example shows the errors.
 */

const FT = 304.8;
const IN = 25.4;
/** The int_partition_gypsum layer set: 3 5/8 in. studs between two boards. */
const WALL = 124;
const GIRT_TOP = Math.round(4 * FT);

export const SHOWCASE_STEEL_BAY_IDS = {
  footings: ["st-ftg-1", "st-ftg-2", "st-ftg-3", "st-ftg-4"],
  columns: ["st-col-1", "st-col-2", "st-col-3", "st-col-4"],
  girders: ["st-g-1", "st-g-2"],
  filler: "st-b-1",
  cantilever: "st-b-2",
  clipped: "st-b-3",
  clips: ["st-clip-1", "st-clip-2"],
  girt: "st-girt-1",
  wall: "st-wall-1",
} as const;

/** A plate from a girder's face to 2 in. or so along the side of the beam it holds. */
const CLIP = { lengthMm: 160, thicknessMm: 10, heightMm: 230 } as const;
const CLIP_TYPE: PartTypeDefinition = {
  familyName: "Beam clip", typeName: "3/8 x 9 in. plate", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, CLIP.heightMm / 2], size: [CLIP.thicknessMm, CLIP.lengthMm, CLIP.heightMm] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [CLIP.thicknessMm, CLIP.lengthMm] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

export const SHOWCASE_STEEL_GROUP = "group-s602-steel-bay";

export function showcaseSteelConnectivity(): readonly Command[] {
  const groupId = SHOWCASE_STEEL_GROUP;
  const sheetId = "sheet-s602-steel-connectivity";
  const viewId = "view-s602-steel-plan";
  const ids = SHOWCASE_STEEL_BAY_IDS;
  // Isolated from the campus and the precast bays.
  const at = (x: number, y: number) => ({ x: Math.round(400_000 + x * FT), y: Math.round(460_000 + y * FT) });
  const corners: readonly (readonly [number, number])[] = [[0, 0], [20, 0], [0, 12], [20, 12]];
  const columns: Command[] = corners.flatMap(([x, y], i): Command[] => [
    {
      type: "create_element", elementId: `st-ftg-${i + 1}`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
      placement: { kind: "point", position: at(x, y) }, baseOffsetMm: -Math.round(8 * IN),
      size: { widthMm: Math.round(4 * FT), depthMm: Math.round(4 * FT) }, values: { mark: `SF-${i + 1}` },
    },
    {
      type: "create_element", elementId: `st-col-${i + 1}`, levelId: "L1", kind: "column", material: "steel",
      placement: { kind: "point", position: at(x, y) }, size: { widthMm: Math.round(10 * IN), depthMm: Math.round(10 * IN) },
      topLevelId: "L2", values: { mark: `SC-${i + 1}` },
    },
  ]);
  const beam = (elementId: string, mark: string, from: readonly [number, number], to: readonly [number, number], values: Record<string, string> = {}): Command => ({
    type: "create_element", elementId, levelId: "L2", kind: "beam", label: mark,
    placement: { kind: "line", start: at(from[0], from[1]), end: at(to[0], to[1]) },
    size: { widthMm: Math.round(6 * IN), depthMm: Math.round(16 * IN) }, values: { "material.id": "steel", mark, ...values },
  });
  /** Half of a girder's or beam's drawn 6 in. width. */
  const half = Math.round(6 * IN) / 2;
  const clipX = at(14, 0).x + half + CLIP.thicknessMm / 2;
  const clip = (i: 0 | 1, y: number): Command => ({
    type: "place_part", partId: ids.clips[i], typeId: "showcase.beam-clip", partType: CLIP_TYPE, levelId: "L2", position: { x: clipX, y }, offsetMm: -Math.round(12 * IN), mark: `CL-${i + 1}`,
  });
  // The outside of the wall and of the 10 in. columns line up, and the girt lies against the columns.
  const outside = Math.round(10 * IN) / 2;
  const wallX = -(outside - WALL / 2) / FT, girtX = -(outside + half) / FT;
  return [
    { type: "create_group", groupId, name: "S-602 Steel Connectivity", defaultVisibility: "hide" },
    ...columns,
    // 1 in. clear of each 10 in. column's face.
    beam(ids.girders[0], "SG-1", [0.5, 0], [19.5, 0]),
    beam(ids.girders[1], "SG-2", [0.5, 12], [19.5, 12]),
    // 1 in. clear of each 6 in. girder's face, at a station with no column.
    beam(ids.filler, "SB-1", [7, 4 / 12], [7, 12 - 4 / 12]),
    beam(ids.cantilever, "SB-2", [20.5, 12], [24, 12], { "struct.end_condition_end": "free" }),
    // 4 in. clear of each girder's face, past the check's 2 in., with a clip that touches the girder and the beam.
    beam(ids.clipped, "SB-3", [14, 7 / 12], [14, 12 - 7 / 12]),
    clip(0, at(0, 0).y + half + CLIP.lengthMm / 2),
    clip(1, at(0, 12).y - half - CLIP.lengthMm / 2),
    { type: "set_element_class", elementIds: [...ids.clips], classId: "struct.framing_part" },
    {
      type: "create_element", elementId: ids.wall, levelId: "L1", kind: "wall", label: "W-1",
      values: { mark: "W-1", "material.layer_set": "architecture.int_partition_gypsum", "material.exterior_side": "left", "architecture.is_external": false },
      placement: { kind: "line", start: at(wallX, 5 / 12), end: at(wallX, 12 - 5 / 12) }, size: { thicknessMm: WALL, heightMm: Math.round(8 * FT) },
    },
    {
      type: "create_element", elementId: ids.girt, levelId: "L1", kind: "beam", label: "GT-1",
      placement: { kind: "line", start: at(girtX, 0), end: at(girtX, 12) },
      size: { widthMm: Math.round(6 * IN), depthMm: Math.round(8 * IN) }, values: { "material.id": "steel", mark: "GT-1" },
    },
    {
      type: "set_element_placement", elementId: ids.girt,
      placement: { kind: "line", levelId: "L1", start: at(girtX, 0), end: at(girtX, 12), lateral: "center", vertical: "top", startOffsetMm: GIRT_TOP, endOffsetMm: GIRT_TOP },
    },
    { type: "assign_elements_to_group", groupId, ids: [...ids.footings, ...ids.columns, ...ids.girders, ids.filler, ids.cantilever, ids.clipped, ...ids.clips, ids.girt, ids.wall] },
    {
      type: "create_view", viewId, name: "Steel Connectivity Bay Framing Plan", viewType: "floor_plan",
      crop: { min: at(-5, -5), max: at(29, 17) },
      props: { level: "Level 2", scale: 48, discipline: "structure", groupDisplay: { [groupId]: "show" }, hiddenCategories: ["part_marks"] },
    },
    ...([["SC-1", -1.8, -1.2], ["SC-2", 20.8, -1.2], ["SC-3", -1.8, 13.6], ["SC-4", 18.6, 13.6], ["SG-1", 10, -0.9], ["SG-2", 10, 13.4], ["SB-1", 8, 6], ["SB-3", 15, 6], ["CL-1", 15, 1.4], ["CL-2", 15, 11.2], ["SB-2 (FREE END)", 21.5, 13.4]] as const).map(([mark, x, y]): Command => ({
      type: "create_text_note", itemId: `note-s602-${mark.slice(0, 4).toLowerCase()}`, ownerId: viewId, at: at(x, y), width: mark.length === 4 ? 12 : 32, textSize: 2.4,
      paragraphs: [{ runs: [{ text: mark }] }],
    })),
    // The columns and each girder's stop short of their faces show in elevation.
    {
      type: "create_view", viewId: "view-s602-steel-section", name: "Section at SG-1", viewType: "section",
      crop: { min: { x: -2 * FT, y: -3 * FT }, max: { x: 28 * FT, y: 17 * FT } },
      props: {
        scale: 48, discipline: "structure", groupDisplay: { [groupId]: "show" },
        section: { start: at(-4, -0.2), end: at(24, -0.2), depthMm: Math.round(2 * FT), direction: 1 },
      },
    },
    // The girt along its wall and across the outside of the two columns.
    {
      type: "create_view", viewId: "view-s602-girt-plan", name: "Girt and Wall Plan", viewType: "floor_plan",
      crop: { min: at(-3, -2), max: at(3, 14) },
      props: { level: "Level 1", scale: 48, discipline: "structure", groupDisplay: { [groupId]: "show" }, hiddenElementIds: [...ids.footings] },
    },
    ...([["GT-1", -2.4, 6], ["W-1", 0.6, 6], ["SC-1", 0.8, 1.4], ["SC-3", 0.8, 12.3]] as const).map(([mark, x, y]): Command => ({
      type: "create_text_note", itemId: `note-s602-girt-${mark.toLowerCase()}`, ownerId: "view-s602-girt-plan", at: at(x, y), width: 12, textSize: 2.4, paragraphs: [{ runs: [{ text: mark }] }],
    })),
    { type: "create_sheet", sheetId, number: "S-602", name: "STEEL ANALYTICAL CONNECTIVITY", discipline: "structure", group: "Structural", sortOrder: 360.5 },
    { type: "place_viewport", viewportId: "vp-s602-plan", sheetId, viewId, center: { x: 280, y: 200 } },
    { type: "place_viewport", viewportId: "vp-s602-girt-plan", sheetId, viewId: "view-s602-girt-plan", center: { x: 610, y: 430 } },
    { type: "place_viewport", viewportId: "vp-s602-section", sheetId, viewId: "view-s602-steel-section", center: { x: 280, y: 440 } },
    {
      type: "create_text_note", itemId: "note-s602-checks", ownerId: sheetId, at: { x: 520, y: 200 }, width: 240, textSize: 3,
      paragraphs: [
        { runs: [{ text: "STEEL CONNECTS ON CENTERLINES", bold: true }] },
        { runs: [{ text: "1. SG-1, SG-2, SB-1 AND SB-2 STOP 1 IN. FROM THE SUPPORT FACES. THE EXAMPLE ALLOWS A 2 IN. MODELING TOLERANCE." }] },
        { runs: [{ text: "2. SB-1 FRAMES INTO BOTH GIRDERS. THE DESIGNER MARKED THE OUTER TIP OF CANTILEVER SB-2 AS FREE." }] },
        { runs: [{ text: "3. VERIFY EACH CONNECTION DETAIL, RESTRAINT AND CAPACITY SEPARATELY." }] },
        { runs: [{ text: "4. RUN steel-connectivity-check TO REVIEW A 9 IN. GAP AT SB-1. A POST BENEATH IT DOES NOT PROVE A CONNECTION." }] },
        { runs: [{ text: "5. SB-3 STOPS 4 IN. FROM EACH GIRDER. CLIPS CL-1 AND CL-2 (struct.framing_part) TOUCH THE GIRDER AND THE BEAM, SO ITS ENDS ARE NOT REPORTED. A CLIP 1/16 IN. CLEAR OF EITHER ONE IS." }] },
        { runs: [{ text: "6. GIRT GT-1 RUNS ALONG WALL W-1 AND ACROSS THE OUTSIDE OF COLUMNS SC-1 AND SC-3. ITS ENDS ARE CHECKED AGAINST THE COLUMNS, NOT THE ENDS OF THE WALL." }] },
      ],
    },
  ];
}
