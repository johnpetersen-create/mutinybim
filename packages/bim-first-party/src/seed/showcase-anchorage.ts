// SPDX-License-Identifier: Apache-2.0
import { ANCHOR_ASSEMBLY_CATEGORY, ANCHOR_ASSEMBLY_CLASS, ANCHOR_KEYS, ANCHOR_ROD_SCHEDULE, BASE_PLATE_SCHEDULE, CAST_IN_PART_CLASS_ID, encodePattern, encodeRods, rectangularPattern, straightBarMat, type RodPattern, type RodPoint } from "@permitzip/bim-pack-structural";
import { EXCLUDE_PAD_STUDIES } from "./showcase-pad-footing";
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";

/**
 * S-521: base plates with anchor rods, modeled and scheduled, never designed.
 *
 * Three footings below Level 1 carry a base plate each, on the footing's top:
 *
 * - BP1: 16 x 12 x 1 in. plate, four 3/4 in. rods in a 2 x 2 pattern.
 * - BP2: 14 x 14 x 3/4 in. plate turned 45 degrees, a 3 x 2 pattern from edge
 *   distances. The plan, the section and 3D all turn with it.
 * - BP3: 16 x 12 x 1 in. plate with three rods at stated coordinates, on a
 *   12 in. square footing. The plate is wider than the concrete under it: a
 *   warning (`struct.anchor_assembly_review`), not an error.
 *
 * Every size, rod diameter, length and embedment is a number typed here and
 * stored as given. Nothing is chosen or computed from a load. The plan
 * shows the plate, its holes and rods; the section cuts through the rods;
 * the ANCHOR ROD and BASE PLATE schedules read the same elements (plate
 * volume and weight come from the plate's own geometry).
 *
 * The footing under BP1 has bars and a tie cast in it, and a detail cuts it
 * through two of the plate's rods at 3/4 in. to the foot: the rods and the bars
 * the cut goes through print solid over the concrete's fill, and the tie and
 * the bars past the cut are outlined inside it (`embeddedBeyond`).
 *
 * Synthetic, in its own group, shown only on S-521.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 660_000;
const Y0 = 380_000;
const at = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });

export const ANCHORAGE_GROUP = "group-s521-anchorage";
export const EXCLUDE_ANCHORAGE = { path: "group_id", op: "not_equals", value: ANCHORAGE_GROUP } as const;
export const ANCHORAGE_SHEET = "sheet-s521";
export const ANCHORAGE_PLAN_VIEW = "view-s521-plan";
export const ANCHORAGE_SECTION_VIEW = "view-s521-section";
export const ANCHORAGE_DETAIL_VIEW = "view-s521-detail";
export const ANCHORAGE_ROD_SCHEDULE_VIEW = "view-s521-anchor-rods";
export const ANCHORAGE_PLATE_SCHEDULE_VIEW = "view-s521-base-plates";
export const ANCHORAGE_PLATE_IDS = ["s521-bp1", "s521-bp2", "s521-bp3"] as const;
/** The steel cast in BP1's footing: bars the detail cuts across, bars along it, and a tie round the rods. */
export const ANCHORAGE_CAST_IN = { across: ["s521-bar-x-1", "s521-bar-x-2", "s521-bar-x-3"], along: ["s521-bar-y-1", "s521-bar-y-2", "s521-bar-y-3"], tie: "s521-t1" } as const;
/** The detail's tags, each with a leader: the cut rods, a cut bar and the tie past the cut. */
export const ANCHORAGE_DETAIL_TAGS = { rods: "tag-s521-rods", bar: "tag-s521-bar", tie: "tag-s521-tie" } as const;
export const ANCHORAGE_SUPPORT_IDS = ["s521-f1", "s521-f2", "s521-f3"] as const;

interface PlateSpec {
  readonly id: string;
  readonly support: string;
  readonly mark: string;
  readonly rodMark: string;
  readonly x: number;
  readonly widthIn: number;
  readonly depthIn: number;
  readonly thicknessIn: number;
  readonly rotationDeg: number;
  readonly rods: readonly RodPoint[];
  readonly pattern: RodPattern;
}

function plates(): readonly PlateSpec[] {
  const rect = (wIn: number, dIn: number, input: Parameters<typeof rectangularPattern>[2]) => rectangularPattern(wIn * IN, dIn * IN, input);
  const p1 = rect(16, 12, { nx: 2, ny: 2, spacingXMm: 10 * IN, spacingYMm: 6 * IN });
  const p2 = rect(14, 14, { nx: 3, ny: 2, edgeXMm: 2 * IN, edgeYMm: 2 * IN });
  return [
    { id: ANCHORAGE_PLATE_IDS[0], support: ANCHORAGE_SUPPORT_IDS[0], mark: "BP1", rodMark: "AR1", x: 0, widthIn: 16, depthIn: 12, thicknessIn: 1, rotationDeg: 0, rods: p1.rods, pattern: p1.pattern },
    { id: ANCHORAGE_PLATE_IDS[1], support: ANCHORAGE_SUPPORT_IDS[1], mark: "BP2", rodMark: "AR2", x: 8, widthIn: 14, depthIn: 14, thicknessIn: 0.75, rotationDeg: 45, rods: p2.rods, pattern: p2.pattern },
    { id: ANCHORAGE_PLATE_IDS[2], support: ANCHORAGE_SUPPORT_IDS[2], mark: "BP3", rodMark: "AR3", x: 16, widthIn: 16, depthIn: 12, thicknessIn: 1, rotationDeg: 0, rods: [{ x: -5 * IN, y: 0 }, { x: 0, y: 3 * IN }, { x: 5 * IN, y: -3 * IN }], pattern: { kind: "custom" } },
  ];
}

/** Three footings below Level 1, their tops at its floor, and a base plate with rods on each. */
export function showcaseAnchorage(): readonly Command[] {
  const supports: readonly (readonly [string, string, number, number])[] = [
    [ANCHORAGE_SUPPORT_IDS[0], "AF-1", 0, 36],
    [ANCHORAGE_SUPPORT_IDS[1], "AF-2", 8, 36],
    [ANCHORAGE_SUPPORT_IDS[2], "AF-3", 16, 12],
  ];
  const footings = supports.map(([id, mark, x, sizeIn]): Command => ({
    type: "create_element",
    elementId: id,
    levelId: "L1",
    kind: "component",
    category: "footing",
    classId: "struct.footing",
    placement: { kind: "point", position: at(x, 0) },
    baseOffsetMm: 0,
    size: { widthMm: sizeIn * IN, depthMm: sizeIn * IN },
    values: { mark, "material.id": "architecture.concrete_slab", "struct.footing_thickness_mm": 24 * IN },
  }));
  const assemblies = plates().map((p): Command => ({
    type: "create_element",
    elementId: p.id,
    levelId: "L1",
    kind: "component",
    category: ANCHOR_ASSEMBLY_CATEGORY,
    classId: ANCHOR_ASSEMBLY_CLASS,
    placement: { kind: "point", position: at(p.x, 0), ...(p.rotationDeg ? { rotationDeg: p.rotationDeg } : {}) },
    baseOffsetMm: 0,
    size: { widthMm: p.widthIn * IN, depthMm: p.depthIn * IN },
    values: {
      mark: p.mark,
      [ANCHOR_KEYS.plateThickness]: p.thicknessIn * IN,
      [ANCHOR_KEYS.holeDiameter]: 1 * IN,
      [ANCHOR_KEYS.rodDiameter]: 0.75 * IN,
      [ANCHOR_KEYS.rodLength]: 18 * IN,
      [ANCHOR_KEYS.rodEmbedment]: 12 * IN,
      [ANCHOR_KEYS.rods]: encodeRods(p.rods),
      [ANCHOR_KEYS.pattern]: encodePattern(p.pattern),
      [ANCHOR_KEYS.rodCount]: p.rods.length,
      [ANCHOR_KEYS.rodMark]: p.rodMark,
      [ANCHOR_KEYS.plateMaterial]: "plate, as specified",
      [ANCHOR_KEYS.rodMaterial]: "rod, as specified",
      [ANCHOR_KEYS.support]: p.support,
    },
  }));
  // Three half-inch bars 30 in. long each way, 3 in. up from the bottom of BP1's footing.
  const bars = straightBarMat("L1", { at: { x: measure("length", X0, "mm"), y: measure("length", Y0, "mm") }, xLength: measure("length", 30, "in"), yLength: measure("length", 30, "in"), xCount: 3, yCount: 3, spacing: measure("length", 12, "in"), diameter: measure("length", 0.5, "in"), lower: "y", bottomCenter: measure("length", -21, "in"), clearGap: measure("length", 0, "in"), mark: "FB" }, (suffix) => `s521-bar-${suffix}`);
  const leg = (y: number, z: number, width: number, height: number): { kind: "box"; center: [number, number, number]; size: [number, number, number] } => ({ kind: "box", center: [0, y * IN, z * IN], size: [0.5 * IN, width * IN, height * IN] });
  const tie: readonly Command[] = [
    {
      type: "place_part",
      partId: ANCHORAGE_CAST_IN.tie,
      typeId: "s521-tie",
      partType: {
        familyName: "Tie", typeName: "12 x 14 in.", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: [],
        symbol: [{ kind: "polyline", closed: false, points: [[0, -6 * IN], [0, 6 * IN]] }],
        geometry: [leg(-5.75, -10, 0.5, 14), leg(5.75, -10, 0.5, 14), leg(0, -3.25, 11, 0.5), leg(0, -16.75, 11, 0.5)],
        source: { kind: "script", key: "showcase-anchorage" },
      },
      levelId: "L1",
      position: at(0, 0),
      offsetMm: 0,
      mark: "T1",
    },
    // What makes it steel in concrete, not a service (`equipment.setClass` in a script).
    { type: "set_element_class", elementIds: [ANCHORAGE_CAST_IN.tie], classId: CAST_IN_PART_CLASS_ID },
  ];
  return [...footings, ...assemblies, ...bars, ...tie];
}

/** The plan, the section, both schedules and sheet S-521. Run after `showcaseAnchorage`. */
export function showcaseAnchorageSheet(model: ModelState): readonly Command[] {
  const ids = [...ANCHORAGE_SUPPORT_IDS, ...ANCHORAGE_PLATE_IDS, ...ANCHORAGE_CAST_IN.across, ...ANCHORAGE_CAST_IN.along, ANCHORAGE_CAST_IN.tie].filter((id) => model.elements[id] !== undefined);
  const show = { [ANCHORAGE_GROUP]: "show" as const };
  return [
    { type: "create_group", groupId: ANCHORAGE_GROUP, name: "S-521 Base plates", description: "Base plates with anchor rods, shown only on S-521.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: ANCHORAGE_GROUP },
    {
      type: "create_view",
      viewId: ANCHORAGE_PLAN_VIEW,
      name: "Base plates plan",
      viewType: "floor_plan",
      crop: { min: at(-3, -3), max: at(19, 3) },
      props: { level: "Level 1", scale: 24, discipline: "structure", groupDisplay: show, categoryOverrides: { [CAST_IN_PART_CLASS_ID]: { visible: false } } },
    },
    {
      type: "create_view",
      viewId: ANCHORAGE_SECTION_VIEW,
      name: "Section through the anchor rods",
      viewType: "section",
      crop: { min: { x: 0, y: -4 * FT }, max: { x: 22 * FT, y: 1.5 * FT } },
      props: {
        scale: 24,
        discipline: "structure",
        groupDisplay: show,
        // West to east across the three plates 3 in. north of their centres, looking north: through BP1's far rods and BP3's middle rod.
        section: { start: at(-3, 0.25), end: at(19, 0.25), depthMm: 1 * FT, direction: 1, referencingViewId: ANCHORAGE_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    {
      type: "create_view",
      viewId: ANCHORAGE_DETAIL_VIEW,
      name: "Steel cast in the footing at BP1",
      viewType: "section",
      crop: { min: { x: 0, y: -2.5 * FT }, max: { x: 5.5 * FT, y: 1 * FT } },
      props: {
        scale: 16,
        discipline: "structure",
        detailLevel: "medium",
        embeddedBeyond: true,
        // A generic part prints lighter in a structure view until the view says otherwise.
        categoryOverrides: { [CAST_IN_PART_CLASS_ID]: { halftone: false } },
        groupDisplay: show,
        // North to south through BP1's east rods, 5 in. off its centre, looking west: across one set of bars, short of the tie.
        section: { start: at(5 / 12, 2.4), end: at(5 / 12, -2.5), depthMm: 1.5 * FT, direction: -1, referencingViewId: ANCHORAGE_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    { type: "add_drawing_item", itemId: ANCHORAGE_DETAIL_TAGS.rods, ownerId: ANCHORAGE_DETAIL_VIEW, shape: "tag", points: [{ x: 4.4 * FT, y: 0.6 * FT }], tag: { elementId: ANCHORAGE_PLATE_IDS[0], template: "mark", leader: true } },
    { type: "add_drawing_item", itemId: ANCHORAGE_DETAIL_TAGS.tie, ownerId: ANCHORAGE_DETAIL_VIEW, shape: "tag", points: [{ x: 4.6 * FT, y: -0.8 * FT }], tag: { elementId: ANCHORAGE_CAST_IN.tie, template: "mark", leader: true } },
    { type: "add_drawing_item", itemId: ANCHORAGE_DETAIL_TAGS.bar, ownerId: ANCHORAGE_DETAIL_VIEW, shape: "tag", points: [{ x: 4.6 * FT, y: -1.5 * FT }], tag: { elementId: ANCHORAGE_CAST_IN.across[2], template: "mark", leader: true } },
    { type: "create_view", viewId: ANCHORAGE_ROD_SCHEDULE_VIEW, name: "Anchor Rod Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...ANCHOR_ROD_SCHEDULE, filters: [...(ANCHOR_ROD_SCHEDULE.filters ?? []), ...EXCLUDE_PAD_STUDIES] } } },
    { type: "create_view", viewId: ANCHORAGE_PLATE_SCHEDULE_VIEW, name: "Base Plate Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...BASE_PLATE_SCHEDULE, filters: [...(BASE_PLATE_SCHEDULE.filters ?? []), ...EXCLUDE_PAD_STUDIES] } } },
    { type: "create_sheet", sheetId: ANCHORAGE_SHEET, number: "S-521", name: "BASE PLATES AND ANCHOR RODS", discipline: "structure", group: "Structural", sortOrder: 366 },
    { type: "place_viewport", viewportId: "vp-s521-plan", sheetId: ANCHORAGE_SHEET, viewId: ANCHORAGE_PLAN_VIEW, center: { x: 220, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s521-section", sheetId: ANCHORAGE_SHEET, viewId: ANCHORAGE_SECTION_VIEW, center: { x: 220, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s521-detail", sheetId: ANCHORAGE_SHEET, viewId: ANCHORAGE_DETAIL_VIEW, center: { x: 150, y: 470 } },
    { type: "place_viewport", viewportId: "vp-s521-rods", sheetId: ANCHORAGE_SHEET, viewId: ANCHORAGE_ROD_SCHEDULE_VIEW, center: { x: 600, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s521-plates", sheetId: ANCHORAGE_SHEET, viewId: ANCHORAGE_PLATE_SCHEDULE_VIEW, center: { x: 600, y: 300 } },
    {
      type: "create_text_note",
      itemId: "note-s521-basis",
      ownerId: ANCHORAGE_SHEET,
      at: { x: 450, y: 440 },
      width: 250,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "BASE PLATE AND ANCHOR ROD BASIS", bold: true }] },
        { runs: [{ text: "1. PLATE SIZES, ROD DIAMETERS, LENGTHS, EMBEDMENTS AND COORDINATES ARE AS STATED. NONE IS DESIGNED, SELECTED OR CHECKED AGAINST A LOAD OR A CODE." }] },
        { runs: [{ text: "2. PLATE VOLUME AND WEIGHT COME FROM THE PLATE'S OWN GEOMETRY (HOLES TAKEN OUT) AT STEEL'S NOMINAL DENSITY. MATERIAL FIELDS ARE LABELS." }] },
        { runs: [{ text: "3. BP3 IS WIDER THAN ITS FOOTING: A WARNING TO REVIEW (struct.anchor_assembly_review), NOT AN ERROR." }] },
        { runs: [{ text: "4. DETAIL 3 SHOWS STEEL CAST IN THE FOOTING. THE RODS AND BARS THE CUT GOES THROUGH PRINT SOLID; THE TIE (struct.cast_in_part) AND THE BARS PAST THE CUT ARE OUTLINED (SHOW EMBEDDED PARTS PAST THE CUT)." }] },
        { runs: [{ text: "5. SYNTHETIC DEMONSTRATION ASSEMBLIES, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
