// SPDX-License-Identifier: Apache-2.0
import { OPENING_FILL_OFFSET_KEY, type Command, type PartTypeDefinition, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/**
 * A-208: recesses cut part way into a wall (`building.wallRecess`), and what they do when the wall is edited. Two walls
 * on Level 1 are made alike, 20 ft long, 10 ft high and 8 in. thick, with a 3 ft door and two recesses in the north face:
 * one 24 x 30 in. and 5 1/2 in. deep beside the door, and one 7 ft high and 2 in. deep from the wall's start to 4 ft.
 *
 * - WR-1 stays as made.
 * - WR-2's west end, its start, is then dragged 4 ft out. The door and the recess beside it stay where they are in plan.
 *   The other recess says no `fromMm`, so it follows the end and is 8 ft long.
 * - FEC-1, a cabinet 22 x 28 in. and 5 in. deep, stands in WR-2's recess beside the door. Clash checks read the wall as it
 *   is left, so it is clear of it.
 * - WR-3 has one recess, 2 in. deep and 8 ft high from end to end, that takes its door in whole (#287). The door stays
 *   where it is, in the 6 in. of wall behind.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 460_000;
const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

export const WALL_RECESS_GROUP = "group-a208-recesses";
/** Its two doors stay out of the building's door schedule. */
export const EXCLUDE_WALL_RECESSES = { path: "group_id", op: "not_equals", value: WALL_RECESS_GROUP } as const;
export const WALL_RECESS_SHEET = "sheet-a208-recesses";
export const WALL_RECESS_IDS = { made: "a208-wall-1", dragged: "a208-wall-2", doors: ["a208-door-1", "a208-door-2"], through: "a208-wall-3", throughDoor: "a208-door-3", cabinet: "a208-cabinet" } as const;
/** The cabinet, in.: 1 in. clear in the recess all round, and 1/2 in. behind. */
const CABINET = { width: 22, height: 28, depth: 5 } as const;
const CABINET_TYPE: PartTypeDefinition = {
  familyName: "Showcase recessed cabinet", typeName: `${CABINET.width} x ${CABINET.height} x ${CABINET.depth} in.`, category: "generic", hosting: "wall_face",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, (-CABINET.depth / 2) * IN, 0], size: [CABINET.width * IN, CABINET.depth * IN, CABINET.height * IN] }],
  symbol: [{ kind: "rect", center: [0, (-CABINET.depth / 2) * IN], size: [CABINET.width * IN, CABINET.depth * IN] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};
/** Each wall's volume, worked by hand: its face less the 3 x 7 ft door, 8 in. thick, less 2 x 2.5 ft x 5 1/2 in., less the 7 ft high recess at its end, 2 in. deep. */
const volumeCf = (longFt: number, endFt: number): number => (longFt * 10 - 21) * (8 / 12) - 2 * 2.5 * (5.5 / 12) - endFt * 7 * (2 / 12);
export const WALL_RECESS_VOLUMES_CF = { made: volumeCf(20, 4), dragged: volumeCf(24, 8), through: 179 * (8 / 12) - (20 * 8 - 21) * (2 / 12) } as const;

const VOLUMES: ScheduleDefinitionV2 = {
  name: "RECESSED WALLS",
  source: { kind: "classes", classes: ["arch.wall"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "length", kind: "field", path: "qto.length", heading: "LENGTH" },
    { id: "qto.area_net", kind: "field", path: "qto.area_net", heading: "FACE AREA" },
    { id: "qto.volume", kind: "field", path: "qto.volume", heading: "VOLUME" },
  ],
  filters: [{ path: "group_id", op: "equals", value: WALL_RECESS_GROUP }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.4, emptyText: "NONE" },
};

export function showcaseWallRecesses(): readonly Command[] {
  const { made, dragged, doors, through, throughDoor, cabinet } = WALL_RECESS_IDS;
  /** WR-3 stands clear of the other two, so their views don't reach it. */
  const Y3 = -60;
  const groupId = WALL_RECESS_GROUP, sheetId = WALL_RECESS_SHEET;
  const views = { plan: "view-a208-plan", before: "view-a208-before", after: "view-a208-after", section: "view-a208-section", iso: "view-a208-3d", volumes: "view-a208-volume", throughPlan: "view-a208-through-plan", through: "view-a208-through" } as const;
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  // Both walls run east, so their left face is the north one.
  const wall = (elementId: string, doorId: string, n: number, yFt: number): readonly Command[] => [
    {
      type: "create_element", elementId, levelId: "L1", kind: "wall", values: { mark: `WR-${n}`, "material.id": "architecture.cmu_concrete", "architecture.is_external": false },
      placement: { kind: "line", start: at(0, yFt), end: at(20, yFt) }, size: { thicknessMm: 8 * IN, heightMm: 10 * FT },
    },
    { type: "create_hosted", elementId: doorId, hostId: elementId, kind: "opening", openingType: "door", mark: `WR-D${n}`, s: 8 * FT, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT } },
    { type: "set_wall_cut", wallId: elementId, cutId: "cabinet", cut: { kind: "recess", face: "left", fromMm: 11 * FT, toMm: 13 * FT, bottomMm: 3 * FT, topMm: 5.5 * FT, depthMm: 5.5 * IN } },
    // No fromMm: it runs to the wall's start, wherever that goes.
    { type: "set_wall_cut", wallId: elementId, cutId: "shelves", cut: { kind: "recess", face: "left", toMm: 4 * FT, bottomMm: 0, topMm: 7 * FT, depthMm: 2 * IN } },
  ];
  // The building's ceiling levels mean nothing here.
  const cut = { ...show, hiddenElementIds: ["L1_CLG", SHOWCASE_CEILING_LEVEL] };
  /** Looking south at a wall's recessed face. */
  const face = (viewId: string, name: string, yFt: number): Command => ({
    type: "create_view", viewId, name, viewType: "elevation", crop: { min: { x: 0, y: -1 * FT }, max: { x: 28 * FT, y: 11 * FT } },
    props: { ...cut, scale: 32, section: { start: at(21, yFt + 3), end: at(-7, yFt + 3), depthMm: 3.5 * FT, direction: 1 } },
  });
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  const label = (text: string, xFt: number, yFt: number, ownerId: string = views.plan): Command => ({
    type: "add_drawing_item", itemId: `tag-a208-${text.toLowerCase()}`, ownerId, shape: "text", points: [at(xFt, yFt)], text, textSize: 2.4,
  });
  return [
    ...wall(made, doors[0], 1, 8),
    ...wall(dragged, doors[1], 2, 0),
    { type: "move_line_end", elementId: dragged, end: "start", to: at(-4, 0) },
    // In the middle of the recess: 16 ft along the wall now, and 4 ft 3 in. up.
    {
      type: "place_part", partId: cabinet, typeId: "showcase.recessed-cabinet", partType: CABINET_TYPE, levelId: "L1", position: at(12, 4 / 12), offsetMm: 4.25 * FT, mark: "FEC-1",
      host: { kind: "wall_face", elementId: dragged, stationMm: 16 * FT, side: 1, faceOffsetMm: 0 },
    },
    {
      type: "create_element", elementId: through, levelId: "L1", kind: "wall", values: { mark: "WR-3", "material.id": "architecture.cmu_concrete", "architecture.is_external": false },
      placement: { kind: "line", start: at(0, Y3), end: at(20, Y3) }, size: { thicknessMm: 8 * IN, heightMm: 10 * FT },
    },
    // Its frame is as deep as the wall left behind the recess, and centred in it: 1 in. south of the wall's middle.
    { type: "create_hosted", elementId: throughDoor, hostId: through, kind: "opening", openingType: "door", mark: "WR-D3", s: 8 * FT, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT }, values: { "architecture.frame_depth": 6 * IN, [OPENING_FILL_OFFSET_KEY]: -1 * IN } },
    { type: "set_wall_cut", wallId: through, cutId: "end-to-end", cut: { kind: "recess", face: "left", bottomMm: 0, topMm: 8 * FT, depthMm: 2 * IN } },
    { type: "create_group", groupId, name: "A-208 Wall Recesses", description: "Two walls with a door and two recesses, one after its end was moved and with a cabinet in a recess, and one with a door inside its recess; shown only on A-208.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: [made, dragged, ...doors, through, throughDoor, cabinet] },
    {
      type: "create_view", viewId: views.plan, name: "Wall Recess Plan", viewType: "floor_plan", crop: { min: at(-5, -4.5), max: at(21, 12) },
      props: { ...show, level: "Level 1", scale: 32, detailLevel: "fine" },
    },
    face(views.before, "North Face of WR-1, as Made", 8),
    face(views.after, "North Face of WR-2, Its End Moved", 0),
    {
      type: "create_view", viewId: views.throughPlan, name: "Plan of WR-3", viewType: "floor_plan", crop: { min: at(-1, Y3 - 3), max: at(21, Y3 + 3.8) },
      props: { ...show, level: "Level 1", scale: 32, detailLevel: "fine" },
    },
    face(views.through, "North Face of WR-3, a Door in Its Recess", Y3),
    // Through the recess beside the door, looking west to the one at the wall's end.
    {
      type: "create_view", viewId: views.section, name: "Section Through WR-2", viewType: "section", crop: { min: { x: 0, y: -1 * FT }, max: { x: 5 * FT, y: 11 * FT } },
      props: { ...cut, scale: 24, section: { start: at(12.65, -2.5), end: at(12.65, 2.5), depthMm: 17 * FT, direction: 1, referencingViewId: views.plan } },
    },
    { type: "create_3d_view", viewId: views.iso, name: "Wall Recesses from the North-West", fit: { elementIds: [made, dragged, ...doors, cabinet] }, lookFrom: "north_west", projection: "orthographic", showCropBox: false },
    { type: "set_view_properties", viewId: views.iso, props: { ...show, scale: 64, hiddenElementIds: [through, throughDoor] } },
    { type: "create_view", viewId: views.volumes, name: "Recessed Walls", viewType: "schedule", props: { discipline: "architecture", scheduleV2: VOLUMES } },
    label("WR-1", 16, 8.9), label("WR-2", 16, 0.9), label("WR-3", 16, Y3 + 0.9, views.throughPlan),
    { type: "create_sheet", sheetId, number: "A-208", name: "RECESSES IN A WALL", discipline: "architecture", group: "Architectural", sortOrder: 208 },
    { type: "place_viewport", viewportId: "vp-a208-plan", sheetId, viewId: views.plan, center: { x: 165, y: 115 } },
    { type: "place_viewport", viewportId: "vp-a208-after", sheetId, viewId: views.after, center: { x: 165, y: 285 } },
    { type: "place_viewport", viewportId: "vp-a208-before", sheetId, viewId: views.before, center: { x: 165, y: 430 } },
    { type: "place_viewport", viewportId: "vp-a208-section", sheetId, viewId: views.section, center: { x: 375, y: 150 } },
    { type: "place_viewport", viewportId: "vp-a208-3d", sheetId, viewId: views.iso, center: { x: 580, y: 150 } },
    { type: "place_viewport", viewportId: "vp-a208-through-plan", sheetId, viewId: views.throughPlan, center: { x: 415, y: 505 } },
    { type: "place_viewport", viewportId: "vp-a208-through", sheetId, viewId: views.through, center: { x: 660, y: 495 } },
    { type: "place_viewport", viewportId: "vp-a208-volume", sheetId, viewId: views.volumes, center: { x: 420, y: 430 } },
    {
      type: "create_text_note", itemId: "note-a208-recesses", ownerId: sheetId, at: { x: 520, y: 290 }, width: 250, textSize: 3,
      paragraphs: [
        { runs: [{ text: "RECESSES IN A WALL", bold: true, size: 4.5 }] },
        line("WR-1   AS MADE. A RECESS 24 X 30 IN. AND 5 1/2 IN. DEEP BESIDE THE DOOR, AND ONE 2 IN. DEEP FROM THE WEST END TO 4 FT."),
        line("WR-2   MADE THE SAME, THEN ITS WEST END WAS MOVED 4 FT OUT. THE DOOR AND THE RECESS BESIDE IT STAYED IN PLACE. THE OTHER RECESS RUNS TO THE END, SO IT FOLLOWED: 8 FT LONG NOW."),
        line("WR-3   ONE RECESS 2 IN. DEEP AND 8 FT HIGH, END TO END. IT TAKES THE DOOR IN WHOLE, SO THE DOOR STAYS, IN THE 6 IN. OF WALL BEHIND. THE BIMSCRIPT EXAMPLE IS DOOR-IN-RECESS."),
        line("FEC-1   A CABINET 22 X 28 IN. AND 5 IN. DEEP IN THE RECESS OF WR-2. CLASH CHECKS READ THE WALL WITH ITS RECESSES CUT, SO IT IS CLEAR OF THE WALL."),
        line("The volume leaves the recesses out: 112.4, 134.4 and 96.2 cu ft. The face area doesn't."),
        line("A recess that crosses a door's jamb or head, or meets another recess on the same face, is refused, with the reason. So is a hole right through the wall where a door is. The BIMScript example wall-cuts shows the first two."),
        line("The IFC export writes each recess as an IfcOpeningElement (RECESS) voiding the wall, and re-import brings it back."),
      ],
    },
  ];
}
