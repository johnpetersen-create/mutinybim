// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type Command, type ModelState } from "@permitzip/bim-kernel";
import { racewayProductDefinition } from "@permitzip/bim-pack-electrical";
import { showcaseTable } from "./showcase-table";

/**
 * E-207: a conduit taken round a column by the first of the routes
 * `routes.suggestConduit` finds. The sheet's test asks for the routes again in
 * this model and holds the drawn conduit and the table to the answer. Synthetic,
 * far outside the campus and hidden in every other view. Mirrors the
 * conduit-route-suggestions example.
 */
const FT = 304.8;
const X0 = 580_000;
const Y0 = 200_000;
const at = (dx: number, dy: number) => ({ x: Math.round(X0 + dx * FT), y: Math.round(Y0 + dy * FT) });

export const CONDUIT_ROUTES_GROUP = "group-e207-conduit-routes";
export const CONDUIT_ROUTES_SHEET = "sheet-e207";
export const CONDUIT_ROUTES_TABLE = "note-e207-routes";
export const CONDUIT_ROUTES_NOTE = "note-e207-basis";
export const CONDUIT_ROUTES_COLUMN = "e207-column";
export const CONDUIT_ROUTES_RUN = "e207-emt";
const PLAN = "view-e207-plan";
/** Two 6 in. bends with a full straight between their tangent points. */
const OFFSET_MM = FT + DEFAULT_SETTINGS.minStraightMm;

/** What was asked, for the sheet's test to ask again. */
export const CONDUIT_ROUTES_ASK = {
  system: { id: "sys-e207-power", kind: "power", name: "Power (E-207 demo)" }, heightMm: 9 * FT, tradeSizeMm: 25.4, clearanceMm: 3 * 25.4,
  start: at(0, 10), end: at(20, 10), region: { min: at(-1, 4), max: at(21, 16) },
} as const;

/** The rows as printed: what the kit answers in this model. */
export const CONDUIT_ROUTES_ROWS = [
  { route: "North of the column", result: "Clear, drawn here", length: "22.1", bends: 4, bendDeg: 360 },
  { route: "South of the column", result: "Clear", length: "22.7", bends: 4, bendDeg: 360 },
  { route: "Straight", result: "Runs into the column", length: "20.0", bends: 0, bendDeg: 0 },
] as const;

/** Corners of the way round: 3 in., half the conduit and what a bend cuts (1.3 mm) clear of the column. */
const WAY_ROUND_X = [X0 + 10 * FT - 397.1, X0 + 10 * FT + 397.1] as const;

export function showcaseConduitRoutes(): readonly Command[] {
  const { system, heightMm, tradeSizeMm, start, end } = CONDUIT_ROUTES_ASK;
  const [west, east] = WAY_ROUND_X;
  const north = start.y + OFFSET_MM;
  return [
    {
      type: "route_run", idPrefix: "e207-offset", levelId: "L1", domain: "conduit",
      size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" }, system,
      elevationMm: 200, riseStyle: "vertices",
      points: ([[0, 200], [0, 650], [63.5, 886.985], [63.5, 1750]] as const).map(([x, elevationMm]) => ({ x: X0 + x, y: Y0 - 2000, elevationMm })),
    },
    // A separate product study outside the route search region. See the raceway-product script.
    {
      type: "place_part", partId: "e207-ll", typeId: "showcase-e207-ll", levelId: "L1", mark: "LL-1",
      position: at(2, 0), offsetMm: 1000, partType: racewayProductDefinition({
        maker: "Synthetic", catalog: "LL-1", source: "Example drawing A, page 1", conduitType: "emt",
        tradeInches: 0.75, outsideDiameterMm: 23.42, internalAreaMm2: 343,
        kind: "LL", widthMm: 48, lengthMm: 160, depthMm: 55,
        hubs: [
          { face: "top", offsetMm: [0, 0], projectionMm: 20, diameterMm: 30 },
          { face: "left", offsetMm: [0, 0], projectionMm: 20, diameterMm: 30 },
        ],
      }),
    },
    {
      type: "create_element", elementId: "e207-footing", kind: "component", category: "footing", classId: "struct.footing_pad", levelId: "L1",
      placement: { kind: "point", position: at(10, 9.5) }, size: { widthMm: 5 * FT, depthMm: 5 * FT }, values: { "struct.footing_thickness_mm": 1.5 * FT },
    },
    { type: "create_element", elementId: CONDUIT_ROUTES_COLUMN, kind: "column", levelId: "L1", placement: { kind: "point", position: at(10, 9.5) }, size: { widthMm: 2 * FT, depthMm: 2 * FT, heightMm: 12 * FT }, values: { "struct.section": "PC24X24" } },
    {
      type: "route_run", idPrefix: CONDUIT_ROUTES_RUN, levelId: "L1", domain: "conduit", size: { shape: "conduit", tradeSizeMm, conduitType: "emt" }, system, elevationMm: heightMm,
      points: [start, { x: west, y: start.y }, { x: west, y: north }, { x: east, y: north }, { x: east, y: end.y }, end],
    },
  ];
}

/** The group, plan, sheet, table and note. Run after `showcaseConduitRoutes`. */
export function showcaseConduitRoutesSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("e207-")).map((el) => el.id);
  const lines = [
    "THE SEARCH IS LIMITED: ONE HEIGHT, SQUARE BENDS, UP TO 4 BENDS, INSIDE A 22 BY 12 FT REGION.",
    "EACH ROUTE WAS BUILT ON A COPY WITH THE MODEL'S OWN BENDS. THE CONDUIT'S OUTSIDE WAS THEN MEASURED AGAINST THE COLUMN.",
    "LENGTH IS ALONG THE CONDUIT, ROUND EACH BEND. THE 3 IN. CLEARANCE IS AN EXAMPLE INPUT.",
    "A PERSON PICKS THE ROUTE. CHECK RATED PENETRATIONS. SUPPORTS, PULL POINTS, FILL AND OTHER CODE RULES ARE NOT CHECKED.",
  ];
  return [
    { type: "create_group", groupId: CONDUIT_ROUTES_GROUP, name: "E-207 Conduit routes", description: "A conduit taken round a column. Shown only on E-207.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: CONDUIT_ROUTES_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Conduit round a column", viewType: "floor_plan", crop: { min: at(-1, 6), max: at(21, 13) },
      props: { level: "Level 1", discipline: "electrical", scale: 12, showLineCodes: false, groupDisplay: { [CONDUIT_ROUTES_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: CONDUIT_ROUTES_SHEET, number: "E-207", name: "CONDUIT ROUTE SUGGESTIONS", discipline: "electrical", group: "Electrical", sortOrder: 509 },
    { type: "place_viewport", viewportId: "vp-e207-plan", sheetId: CONDUIT_ROUTES_SHEET, viewId: PLAN, center: { x: 402, y: 330 } },
    {
      type: "create_view", viewId: "view-e207-body", name: "LL conduit body", viewType: "floor_plan",
      crop: { min: at(1.7, -0.4), max: at(2.3, 0.4) },
      props: { level: "Level 1", discipline: "electrical", scale: 2, showLineCodes: false, groupDisplay: { [CONDUIT_ROUTES_GROUP]: "show" } },
    },
    { type: "place_viewport", viewportId: "vp-e207-body", sheetId: CONDUIT_ROUTES_SHEET, viewId: "view-e207-body", center: { x: 670, y: 107 } },
    {
      type: "create_text_note", itemId: "note-e207-body", ownerId: CONDUIT_ROUTES_SHEET, at: { x: 595, y: 203 }, width: 155, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "LL-1   /   3/4 IN. EMT CONDUIT BODY", bold: true }] },
        { runs: [{ text: "Separate fitting study from synthetic dimensions. See the raceway-product script." }] }],
    },
    {
      type: "create_3d_view", viewId: "view-e207-offset", name: "Box offset", projection: "orthographic", showCropBox: false,
      cropBox: { center: { x: X0 + 32, y: Y0 - 2000, z: 965 }, halfSize: { x: 260, y: 200, z: 900 }, rotationDeg: 0 },
      camera: { eye: { x: X0 + 32, y: Y0 - 5000, z: 965 }, target: { x: X0 + 32, y: Y0 - 2000, z: 965 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 70, orthoHeightMm: 1800 },
    },
    { type: "set_view_properties", viewId: "view-e207-offset", props: { scale: 12, discipline: "electrical", detailLevel: "fine", groupDisplay: { [CONDUIT_ROUTES_GROUP]: "show" } } },
    { type: "place_viewport", viewportId: "vp-e207-offset", sheetId: CONDUIT_ROUTES_SHEET, viewId: "view-e207-offset", center: { x: 88, y: 325 }, scale: 12 },
    {
      type: "create_text_note", itemId: "note-e207-offset", ownerId: CONDUIT_ROUTES_SHEET, at: { x: 44, y: 460 }, width: 72, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "BOX OFFSET", bold: true }] }, { runs: [{ text: "3/4 IN. EMT, 2-1/2 IN. OFFSET, TWO 15 DEG BENDS. OPEN ENDS." }] }],
    },
    showcaseTable(CONDUIT_ROUTES_SHEET, CONDUIT_ROUTES_TABLE, 5, 45, 45, 520, "1 IN. EMT ROUND A 24 IN. COLUMN, 3 IN. CLEAR", [
      "Route | Result | Length (ft) | Bends | Total bend (deg)",
      ...CONDUIT_ROUTES_ROWS.map((r) => `${r.route} | ${r.result} | ${r.length} | ${r.bends} | ${r.bendDeg}`),
    ]),
    {
      type: "create_text_note", itemId: CONDUIT_ROUTES_NOTE, ownerId: CONDUIT_ROUTES_SHEET, at: { x: 45, y: 120 }, width: 520, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "BASIS AND LIMITS", bold: true }] }, ...lines.map((text, i) => ({ runs: [{ text: `${i + 1}. ${text}` }] }))],
    },
  ];
}
