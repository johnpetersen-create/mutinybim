// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  openingReviewSchedule,
  planOpeningReview,
  planUnderlayOpening,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ScheduleDefinitionV2,
  type UnderlayOpeningSpec,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";

/**
 * A-1263: a wall opening placed from one line of a linked architect's DXF, with its recorded opening review,
 * interface request (passing equipment and duct), and sleeve & firestop owners (#2355).
 *
 * A synthetic Level 2 plan in millimetres is linked away from the campus: a 6 m wall drawn as two faces on A-WALL, an
 * opening drawn as one short line on A-OPENING along the wall's centreline, and a small arc on A-OPENING (four
 * chords end to end). The seed models the wall, an air-handling unit (AHU-L2) and a rectangular supply duct passing
 * through the opening, then places the opening with the same kernel plan documents.openingFromCad uses: the line gives
 * the width and centre, the seed gives the height and sill. It refuses a wall face line and one chord of the arc.
 * Finally it records an accepted Storybook opening review via the shared kernel planOpeningReview (the same rule
 * documents.recordOpeningReview uses) with an interfaceRequest naming AHU-L2 and the passing duct, requested size and
 * tolerance, plus sleeveOwner and firestopOwner, and prints the reviewed openings table read back from
 * openingReviewSchedule.
 */
export const CAD_OPENING_GROUP = "group-a1263-cad-opening";
export const CAD_OPENING_REVIEW_ID = "a1263-opening-review";
export const CAD_OPENING_AHU_ID = "a1263-ahu";
export const CAD_OPENING_DUCT_SYSTEM = "sys-a1263-supply";

const UNDERLAY_ID = "a1263-arch-dxf";
const WALL_ID = "a1263-wall";
const OPENING_ID = "a1263-opening";
const AHU_TYPE_ID = "showcase.a1263.ahu";
const DUCT_PREFIX = "a1263-duct";
const DUCT_SYSTEM_ID = CAD_OPENING_DUCT_SYSTEM;
const SHEET_ID = "sheet-a1263-cad-opening";
const PLAN_VIEW = "view-a1263-cad-opening";
const SCHEDULE_VIEW = "view-a1263-reviewed-openings";
const LEVEL = "L2";
// Where the drawing's 0,0 lands in the model: nothing else on Level 2 is near.
const BASE = { x: -240_000, y: 640_000 };
const WALL = { lengthMm: 6000, heightMm: 3000, thicknessMm: 200 };
const OPENING = { heightMm: 1100, sillMm: 300 };
const OPENING_CENTER_Z_MM = OPENING.sillMm + OPENING.heightMm / 2;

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

const at = (x: number, y: number) => ({ x: BASE.x + x, y: BASE.y + y });

function ahuPartType(): PartTypeDefinition {
  return {
    familyName: "Air handling unit",
    typeName: "Level 2 supply unit (A-1263 synthetic)",
    category: "mechanical_equipment",
    description: "Synthetic equipment serving the supply duct passing through OP-1 on A-1263.",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      {
        id: "supply",
        label: "Supply",
        domain: "duct",
        systemKind: "supply_air",
        position: [0, 300, OPENING_CENTER_Z_MM],
        direction: [0, 1, 0],
        shape: "rect",
        width: 900,
        height: 900,
        flowDirection: "out",
      },
    ],
    geometry: [{ kind: "box", center: [0, 0, 750], size: [1200, 600, 1500] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

/** The linked drawing, the wall it shows, and the passing equipment & duct. */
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
      placement: { kind: "line", start: BASE, end: at(WALL.lengthMm, 0) },
      size: { heightMm: WALL.heightMm, thicknessMm: WALL.thicknessMm },
    },
    {
      type: "place_part", partId: CAD_OPENING_AHU_ID, typeId: AHU_TYPE_ID, partType: ahuPartType(),
      levelId: LEVEL, position: at(2950, -900), mark: "AHU-L2",
    },
    {
      type: "route_run", idPrefix: DUCT_PREFIX, levelId: LEVEL, domain: "duct",
      size: { shape: "rect", width: 900, height: 900 }, elevationMm: OPENING_CENTER_Z_MM, insulation: null,
      system: { id: DUCT_SYSTEM_ID, kind: "supply_air", name: "Supply air (A-1263 synthetic)" },
      from: { kind: "part", partId: CAD_OPENING_AHU_ID, connectorId: "supply" },
      points: [at(2950, 650)],
      capEnd: true,
    },
  ];
}

export type CadOpeningRunner = (base: ModelState, commands: readonly Command[]) => ModelState;

/** Places the opening from the A-OPENING line, records its opening review with interfaceRequest and sleeve/firestop owners, and lays out the sheet. */
export function showcaseCadOpeningSheet(model: ModelState, run: CadOpeningRunner): readonly Command[] {
  const placed = planUnderlayOpening(model, { ...ask(OPENING_LINE), mark: "OP-1" }, OPENING_ID);
  if (!placed.ok) throw new Error(`A-1263: the A-OPENING line did not place an opening: ${placed.reason}`);
  const face = planUnderlayOpening(model, ask(FACE_LINE), "a1263-not-placed");
  const arcChord = { from: arcPoint(1), to: arcPoint(2) };
  const arc = planUnderlayOpening(model, ask(arcChord), "a1263-not-placed");
  if (face.ok || arc.ok) throw new Error("A-1263: the wall face line and the arc chord must both be refused.");

  const ductSegs = elementsOfKind(model.elements, "run_segment").filter((s) => s.id.startsWith(DUCT_PREFIX));
  const ductFittings = elementsOfKind(model.elements, "run_fitting").filter((f) => f.id.startsWith(DUCT_PREFIX));
  const passingDuct = ductSegs[0];
  if (!passingDuct) throw new Error("A-1263: missing synthetic supply duct passing through OP-1.");

  const groupIds = [WALL_ID, OPENING_ID, CAD_OPENING_AHU_ID, ...ductSegs.map((s) => s.id), ...ductFittings.map((f) => f.id)];
  const openingCmds: readonly Command[] = [
    placed.command,
    { type: "assign_elements_to_group", groupId: CAD_OPENING_GROUP, ids: groupIds },
  ];
  const withOpening = run(model, openingCmds);

  const reviewCmd = planOpeningReview(withOpening, CAD_OPENING_REVIEW_ID, {
    openingId: OPENING_ID,
    owner: "Architecture",
    decidedBy: "Coordination lead",
    reason: "OP-1 placed from A-OPENING line for AHU-L2 supply duct penetration; sleeve and firestop ownership assigned.",
    disposition: "accepted",
    drawingId: UNDERLAY_ID,
    interfaceRequest: {
      equipmentId: CAD_OPENING_AHU_ID,
      runId: passingDuct.id,
      centerMm: { x: BASE.x + placed.alongMm, y: BASE.y, z: OPENING_CENTER_Z_MM },
      widthMm: placed.widthMm,
      heightMm: OPENING.heightMm,
      toleranceMm: 25,
    },
    sleeveOwner: "Mechanical contractor",
    firestopOwner: "Firestop subcontractor",
  });
  const withReview = run(withOpening, [reviewCmd]);
  const schedule = openingReviewSchedule(withReview, [UNDERLAY_ID]);
  const row = schedule.accepted.find((r) => r.reviewId === CAD_OPENING_REVIEW_ID);
  if (!row || !row.interfaceRequest || !row.sleeveOwner || !row.firestopOwner) {
    throw new Error("A-1263: recorded opening review did not appear in openingReviewSchedule.");
  }

  const req = row.interfaceRequest;
  const reqSizeText = req.diameterMm !== null
    ? `Ø${req.diameterMm} mm (±${req.toleranceMm} mm)`
    : `${req.widthMm} × ${req.heightMm} mm (±${req.toleranceMm} mm)`;
  const passingText = `${req.equipmentId ?? "—"} / ${req.runId ?? "—"}`;
  const reviewedTable: ScheduleDefinitionV2 = {
    name: "REVIEWED OPENINGS — INTERFACE & OWNERSHIP",
    source: {
      kind: "static",
      columns: [
        { key: "mark", label: "Mark", align: "center", widthMm: 18 },
        { key: "size", label: "Opening", align: "center", widthMm: 34 },
        { key: "passing", label: "Passing Equipment / Run", align: "left", widthMm: 58 },
        { key: "request", label: "Interface Request", align: "center", widthMm: 50 },
        { key: "owner", label: "Owner", align: "left", widthMm: 32 },
        { key: "sleeve", label: "Sleeve Owner", align: "left", widthMm: 50 },
        { key: "firestop", label: "Firestop Owner", align: "left", widthMm: 52 },
      ],
      rows: [
        {
          mark: row.mark,
          size: `${row.widthMm} × ${row.heightMm} mm`,
          passing: passingText,
          request: reqSizeText,
          owner: row.owner,
          sleeve: row.sleeveOwner,
          firestop: row.firestopOwner,
        },
      ],
    },
    columns: [
      { id: "mark", kind: "field", path: "mark", heading: "Mark", widthMm: 18 },
      { id: "size", kind: "field", path: "size", heading: "Opening", widthMm: 34 },
      { id: "passing", kind: "field", path: "passing", heading: "Passing Equipment / Run", widthMm: 58 },
      { id: "request", kind: "field", path: "request", heading: "Interface Request", widthMm: 50 },
      { id: "owner", kind: "field", path: "owner", heading: "Owner", widthMm: 32 },
      { id: "sleeve", kind: "field", path: "sleeve", heading: "Sleeve Owner", widthMm: 50 },
      { id: "firestop", kind: "field", path: "firestop", heading: "Firestop Owner", widthMm: 52 },
    ],
    filters: [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.2, emptyText: "—" },
  };

  return [
    ...openingCmds,
    reviewCmd,
    {
      type: "create_view", viewId: PLAN_VIEW, name: "Wall opening from a DXF line", viewType: "floor_plan",
      crop: { min: at(-600, -1450), max: at(WALL.lengthMm + 600, 950) },
      props: { level: "Level 2", scale: 40, discipline: "mechanical", groupDisplay: { [CAD_OPENING_GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: SCHEDULE_VIEW, name: "Reviewed openings — A-1263", viewType: "schedule",
      props: { discipline: "architecture", scheduleV2: reviewedTable },
    },
    {
      type: "create_sheet", sheetId: SHEET_ID, number: "A-1263", name: "WALL OPENING FROM DXF", discipline: "architecture",
      group: "Architectural", sortOrder: 1263, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1263-cad-opening", ownerId: SHEET_ID, at: { x: 22, y: 18 }, width: 300, textSize: 2.7,
      paragraphs: [
        { runs: [{ text: "WALL OPENING PLACED FROM ONE LINE OF A LINKED DXF  /  SYNTHETIC", bold: true }] },
        { runs: [{ text: "The architect's Level 2 plan is linked under the model. The wall, supply unit AHU-L2 and passing duct are modelled; the opening is placed from the one line on layer A-OPENING, named by its two ends." }] },
        { runs: [{ text: `Placed: OP-1, ${placed.widthMm} mm wide, centred ${placed.alongMm} mm along the wall, from line ${OPENING_LINE.from.x},${OPENING_LINE.from.y} to ${OPENING_LINE.to.x},${OPENING_LINE.to.y}. The line gives width and centre only; height ${OPENING.heightMm} mm and sill ${OPENING.sillMm} mm are set by the script. It is an unfilled opening, not a door or window.` }] },
        { runs: [{ text: `Not placed, wall face line on A-WALL: ${face.reason}` }] },
        { runs: [{ text: `Not placed, one chord of the arc on A-OPENING: ${arc.reason}` }] },
        { runs: [{ text: `Opening review recorded with interface request (${passingText}, ${reqSizeText}): sleeve owner ${row.sleeveOwner}, firestop owner ${row.firestopOwner}. Run opening-from-cad or opening-review-sleeve-firestop.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1263-cad-opening", sheetId: SHEET_ID, viewId: PLAN_VIEW, center: { x: 172, y: 144 }, scale: 40, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1263-reviewed-openings", sheetId: SHEET_ID, viewId: SCHEDULE_VIEW, center: { x: 172, y: 214 }, scale: 1, title: "none" },
  ];
}
