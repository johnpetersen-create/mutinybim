// SPDX-License-Identifier: Apache-2.0
import { planUnderlayOpening, type Command, type ModelState, type UnderlayOpeningSpec, type UnderlayVectorData } from "@permitzip/bim-kernel";

/**
 * A-1263: a wall opening placed from one line of a linked architect's DXF (#2355).
 *
 * A synthetic Level 2 plan in millimetres is linked away from the campus: a 6 m wall drawn as two faces on A-WALL, an
 * opening drawn as one short line on A-OPENING along the wall's centreline, and a small arc on A-OPENING (four
 * chords end to end). The seed models the wall, then places the opening with the same kernel plan
 * documents.openingFromCad uses: the line gives the width and centre, the seed gives the height and sill. It also
 * asks for an opening from a wall face line and from one chord of the arc; both are refused and nothing is placed.
 * The sheet shows the drawing under the modelled wall and opening, and a note with each outcome and its reason.
 */
export const CAD_OPENING_GROUP = "group-a1263-cad-opening";

const UNDERLAY_ID = "a1263-arch-dxf";
const WALL_ID = "a1263-wall";
const OPENING_ID = "a1263-opening";
const SHEET_ID = "sheet-a1263-cad-opening";
const PLAN_VIEW = "view-a1263-cad-opening";
const LEVEL = "L2";
// Where the drawing's 0,0 lands in the model: nothing else on Level 2 is near.
const BASE = { x: -240_000, y: 640_000 };
const WALL = { lengthMm: 6000, heightMm: 3000, thicknessMm: 200 };
const OPENING = { heightMm: 1100, sillMm: 300 };

type Seg = readonly [number, number, number, number, number];
const WALL_LAYER = 0, OPENING_LAYER = 1;
const OPENING_LINE = { from: { x: 2400, y: 0 }, to: { x: 3500, y: 0 } };
const FACE_LINE = { from: { x: 0, y: 100 }, to: { x: WALL.lengthMm, y: 100 } };
const arcPoint = (i: number) => ({ x: Math.round(4500 + 300 * Math.cos(Math.PI * i / 4)), y: Math.round(300 * Math.sin(Math.PI * i / 4)) });
const ARC: readonly Seg[] = [0, 1, 2, 3].map((i) => {
  const a = arcPoint(i), b = arcPoint(i + 1);
  return [a.x, a.y, b.x, b.y, OPENING_LAYER] as const;
});

const VECTORS: UnderlayVectorData = {
  cadUnit: "mm",
  layers: [{ name: "A-WALL", color: "#475569", visible: true }, { name: "A-OPENING", color: "#b45309", visible: true }],
  segments: [
    [0, -100, WALL.lengthMm, -100, WALL_LAYER], [0, 100, WALL.lengthMm, 100, WALL_LAYER],
    [0, -100, 0, 100, WALL_LAYER], [WALL.lengthMm, -100, WALL.lengthMm, 100, WALL_LAYER],
    [OPENING_LINE.from.x, OPENING_LINE.from.y, OPENING_LINE.to.x, OPENING_LINE.to.y, OPENING_LAYER],
    ...ARC,
  ],
  bounds: { minX: 0, minY: -100, maxX: WALL.lengthMm, maxY: 300 },
};

const ask = (line: UnderlayOpeningSpec["line"]): UnderlayOpeningSpec => ({
  underlayId: UNDERLAY_ID, wallId: WALL_ID, line, openingLayers: ["A-OPENING"], heightMm: OPENING.heightMm, sillMm: OPENING.sillMm,
});

/** The linked drawing and the wall it shows. */
export function showcaseCadOpeningSetup(): readonly Command[] {
  return [
    { type: "create_group", groupId: CAD_OPENING_GROUP, name: "A-1263 Wall opening from a linked DXF line", defaultVisibility: "hide" },
    {
      type: "place_underlay", underlayId: UNDERLAY_ID, levelId: LEVEL,
      source: { format: "dxf", provider: "local.cad", ref: "showcase/A-1263_Level_2_synthetic.dxf", name: "A-1263_Level_2_synthetic.dxf" },
      placement: { kind: "level", levelId: LEVEL, elevationOffsetMm: -5 },
      displayMode: "background", colorMode: "preserve", opacityPct: 80, locked: true,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, distanceMm: 1000 },
      modelAt: BASE,
      vectors: VECTORS,
    },
    {
      type: "create_element", elementId: WALL_ID, kind: "wall", levelId: LEVEL,
      placement: { kind: "line", start: BASE, end: { x: BASE.x + WALL.lengthMm, y: BASE.y } },
      size: { heightMm: WALL.heightMm, thicknessMm: WALL.thicknessMm },
    },
    { type: "assign_elements_to_group", groupId: CAD_OPENING_GROUP, ids: [WALL_ID] },
  ];
}

/** Places the opening from the A-OPENING line, records the two refusals, and lays out the sheet. */
export function showcaseCadOpeningSheet(model: ModelState): readonly Command[] {
  const placed = planUnderlayOpening(model, { ...ask(OPENING_LINE), mark: "OP-1" }, OPENING_ID);
  if (!placed.ok) throw new Error(`A-1263: the A-OPENING line did not place an opening: ${placed.reason}`);
  const face = planUnderlayOpening(model, ask(FACE_LINE), "a1263-not-placed");
  const arcChord = { from: arcPoint(1), to: arcPoint(2) };
  const arc = planUnderlayOpening(model, ask(arcChord), "a1263-not-placed");
  if (face.ok || arc.ok) throw new Error("A-1263: the wall face line and the arc chord must both be refused.");
  const at = (x: number, y: number) => ({ x: BASE.x + x, y: BASE.y + y });
  return [
    placed.command,
    { type: "assign_elements_to_group", groupId: CAD_OPENING_GROUP, ids: [OPENING_ID] },
    {
      type: "create_view", viewId: PLAN_VIEW, name: "Wall opening from a DXF line", viewType: "floor_plan",
      crop: { min: at(-600, -900), max: at(WALL.lengthMm + 600, 900) },
      props: { level: "Level 2", scale: 30, discipline: "architecture", groupDisplay: { [CAD_OPENING_GROUP]: "show" } },
    },
    {
      type: "create_sheet", sheetId: SHEET_ID, number: "A-1263", name: "WALL OPENING FROM DXF", discipline: "architecture",
      group: "Architectural", sortOrder: 1263, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1263-cad-opening", ownerId: SHEET_ID, at: { x: 22, y: 20 }, width: 290, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WALL OPENING PLACED FROM ONE LINE OF A LINKED DXF  /  SYNTHETIC", bold: true }] },
        { runs: [{ text: "The architect's Level 2 plan is linked under the model. The wall is modelled; the opening is placed from the one line on layer A-OPENING, named by its two ends." }] },
        { runs: [{ text: `Placed: OP-1, ${placed.widthMm} mm wide, centred ${placed.alongMm} mm along the wall, from line ${OPENING_LINE.from.x},${OPENING_LINE.from.y} to ${OPENING_LINE.to.x},${OPENING_LINE.to.y}. The line gives width and centre only; height ${OPENING.heightMm} mm and sill ${OPENING.sillMm} mm are set by the script. It is an unfilled opening, not a door or window.` }] },
        { runs: [{ text: `Not placed, wall face line on A-WALL: ${face.reason}` }] },
        { runs: [{ text: `Not placed, one chord of the arc on A-OPENING: ${arc.reason}` }] },
        { runs: [{ text: "The opening keeps the drawing, layer and line ends in its values. Who owns its sleeve or firestopping is not recorded yet. Run the opening-from-cad example to place one with documents.openingFromCad." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1263-cad-opening", sheetId: SHEET_ID, viewId: PLAN_VIEW, center: { x: 170, y: 150 }, scale: 30, title: "none" },
  ];
}
