// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command, type LengthLabel, type ModelState } from "@permitzip/bim-kernel";
import { RECORDED_FLOOR_CEILING_SERVICES, RECORDED_FLOOR_CEILING_NOT_CHECKED, RECORDED_HIDDEN_SERVICES, RECORDED_HIDDEN_SERVICES_NOT_CHECKED } from "./showcase-hidden-services.recorded";

/**
 * G-950: what is inside the Level 1 wet wall before anyone cuts it. A planned 3 ft by 2 ft cut in the
 * wall's north face (Restroom 102 side), and every pipe, duct, conduit and service part
 * `checks.servicesIn` finds in it: kind, what it carries, size, depth from the face and the panel circuit.
 *
 * The seed can't run the script kit, so the table carries what that read gives on the finished Showcase.
 * `services-in.test.ts` in the script kit runs the read on the Showcase and fails when its rows and these disagree.
 */
export const HIDDEN_SERVICES_SHEET = "sheet-g950-hidden-services";
export const HIDDEN_SERVICES_WALL = "w-l1-wet";
/** The planned cut, in feet: along the wall from its start, and up from its base. Read from the wall's left (north) face. */
export const HIDDEN_SERVICES_REGION = { from: 14, to: 17, bottom: 3, top: 5 } as const;

/** One row of the read, as the sheet prints it. */
export interface HiddenServiceRow {
  readonly id: string;
  readonly kind: string;
  readonly what: string;
  readonly size: string;
  readonly depthMm: number | null;
  readonly circuit: string;
}

const FT = 304.8;
const WALL_START_X = 0;
const WALL_END_X = 18 * FT;
const WALL_Y = 21 * FT;
const VIEW = "view-g950-wet-wall";
const TABLE = "view-g950-hidden-services";
const COLUMNS = [
  { key: "id", label: "ELEMENT", widthMm: 34 },
  { key: "kind", label: "KIND", widthMm: 26 },
  { key: "what", label: "CARRIES / ITEM", widthMm: 36 },
  { key: "size", label: "SIZE", widthMm: 16 },
  { key: "depth", label: "DEPTH FROM FACE", widthMm: 24 },
  { key: "circuit", label: "CIRCUIT", widthMm: 18 },
];

/** Sheet G-950: the wet wall seen from its north face with the wall left out, the planned cut's services, and how to read them. */
export function showcaseHiddenServicesSheet(model: ModelState): Command[] {
  const rows = RECORDED_HIDDEN_SERVICES;
  const r = HIDDEN_SERVICES_REGION;
  const depth = (mm: number | null): LengthLabel | null => mm === null ? null : {
    kind: "length", format: "size", mm, units: "imperial", prefix: "", suffix: "",
  };
  const cells = rows.map(({ depthMm, ...row }) => {
    const el = model.elements[row.id];
    const size = el?.kind === "run_segment" ? el.size : el?.kind === "run_fitting" ? el.ports[0]?.size : undefined;
    return { ...row, size: size ? { kind: "run_size" as const, size } : row.size, depth: depth(depthMm) };
  });
  const circuits = [...new Set(rows.map((row) => row.circuit).filter(Boolean))];
  return [
    {
      type: "create_view", viewId: VIEW, name: "Wet wall from Restroom 102, wall left out", viewType: "section",
      crop: { min: { x: 0, y: -1 * FT }, max: { x: WALL_END_X - WALL_START_X + 4 * FT, y: 13 * FT } },
      props: {
        scale: 48, discipline: "plumbing",
        hiddenCategories: ["walls", "doors_windows", "rooms", "grids"],
        // G-950 explains one planned cut. Reference it on general plans, away from trade annotations.
        section: { start: { x: WALL_END_X + 2 * FT, y: WALL_Y + 2 * FT }, end: { x: WALL_START_X - 2 * FT, y: WALL_Y + 2 * FT }, direction: 1, depthMm: Math.round(3 * FT), showInDisciplines: ["general"] },
      },
    },
    {
      type: "create_view", viewId: TABLE, name: "Services in the planned cut", viewType: "schedule",
      props: {
        discipline: "plumbing",
        scheduleV2: {
          name: "SERVICES IN THE PLANNED CUT",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows: cells },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "Nearest the face first. Depth 0 means the item reaches the face.",
            "Read from the model only. A circuit listed here may be live: confirm on site before cutting.",
            ...(RECORDED_HIDDEN_SERVICES_NOT_CHECKED.length > 0
              ? [`Not checked, so look there before cutting: ${RECORDED_HIDDEN_SERVICES_NOT_CHECKED.map((n) => `${n.id} (${n.reason})`).join("; ")}.`]
              : []),
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: HIDDEN_SERVICES_SHEET, number: "G-950", name: "WHAT IS INSIDE THE WALL", discipline: "general", group: "General", sortOrder: 950, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g950-hidden-services", ownerId: HIDDEN_SERVICES_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `BEFORE CUTTING THE WET WALL: ${rows.length} ITEMS IN A ` }, ...measuredRuns`${(r.to - r.from) * FT} BY ${(r.top - r.bottom) * FT} CUT, ${r.from * FT} TO ${r.to * FT} ALONG, ${r.bottom * FT} TO ${r.top * FT} UP, FROM THE RESTROOM 102 FACE.`].map((run) => ({ ...run, bold: true })) },
        { runs: [{ text: `checks.servicesIn(ctx, { wall: "${HIDDEN_SERVICES_WALL}", face: "left", region: { from: units.ft(${r.from}), to: units.ft(${r.to}), bottom: units.ft(${r.bottom}), top: units.ft(${r.top}) } }) lists every pipe, duct, conduit, fitting and service part whose body passes through the cut, with what it carries, its size, its depth from the face and the panel circuit it is on${circuits.length ? ` (${circuits.join(", ")})` : ""}.` }] },
        { runs: [{ text: "Give { opening: id } to check a wall opening planned in the same script before it is approved: the services-in-wall example cuts one and lists what it would hit." }] },
        { runs: [{ text: "The read never says a circuit is off. That is a site fact. Linked models are not read yet." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g950-wet-wall", sheetId: HIDDEN_SERVICES_SHEET, viewId: VIEW, center: { x: 103, y: 150 } },
    { type: "place_viewport", viewportId: "vp-g950-hidden-services", sheetId: HIDDEN_SERVICES_SHEET, viewId: TABLE, center: { x: 252, y: 150 }, title: "none" },
  ];
}

/**
 * G-954: the same read on a floor and a ceiling. Over Restroom 102, the Level 2 floor under WC-3 read from its top
 * face, the restroom ceiling under the same spot read up from its underside to the floor's underside, and the opening
 * the cold water riser goes up through in the Level 2 floor. Recorded like G-950, by `services-in-floor-showcase.test.ts`.
 */
export const FLOOR_CEILING_SERVICES_SHEET = "sheet-g954-floor-ceiling-services";
export const FLOOR_CEILING_SERVICES_FLOOR = "slab-l2-main";
export const FLOOR_CEILING_SERVICES_CEILING = "clg-l1-restroom";
/** The plan spot both the floor and the ceiling are read over, in feet: two opposite corners. */
export const FLOOR_CEILING_SERVICES_REGION = { from: { x: 3, y: 21.5 }, to: { x: 6, y: 24.5 } } as const;
/** A plan point inside the riser's opening in the Level 2 floor, in feet. */
export const FLOOR_CEILING_SERVICES_OPENING_AT = { x: 5.6, y: 19.6 } as const;

/** One row of G-954: which of the three reads found it, and the item as G-950 prints one. */
export interface FloorCeilingServiceRow extends HiddenServiceRow {
  readonly zone: "floor" | "opening" | "ceiling";
}

const G954_VIEW = "view-g954-restroom-floor";
const G954_TABLE = "view-g954-floor-ceiling-services";
const ZONE_WORDS: Readonly<Record<FloorCeilingServiceRow["zone"], string>> = {
  floor: "FLOOR",
  opening: "RISER OPENING",
  ceiling: "CEILING",
};
const G954_COLUMNS = [
  { key: "zone", label: "READ", widthMm: 25 },
  { key: "id", label: "ELEMENT", widthMm: 32 },
  { key: "kind", label: "KIND", widthMm: 24 },
  { key: "what", label: "CARRIES / ITEM", widthMm: 30 },
  { key: "size", label: "SIZE", widthMm: 25 },
  { key: "depth", label: "DEPTH FROM FACE", widthMm: 24 },
  { key: "circuit", label: "CIRCUIT", widthMm: 16 },
];

/** Sheet G-954: a section north to south through Restroom 102 and the floor over it, and the three reads' items. */
export function showcaseFloorCeilingServicesSheet(model: ModelState): Command[] {
  const rows = RECORDED_FLOOR_CEILING_SERVICES;
  const r = FLOOR_CEILING_SERVICES_REGION;
  const o = FLOOR_CEILING_SERVICES_OPENING_AT;
  const cells = rows.map(({ depthMm, zone, ...row }) => {
    const el = model.elements[row.id];
    const size = el?.kind === "run_segment" ? el.size : el?.kind === "run_fitting" ? el.ports[0]?.size : undefined;
    return {
      ...row, zone: ZONE_WORDS[zone],
      size: size ? { kind: "run_size" as const, size } : row.size,
      depth: depthMm === null ? null : { kind: "length" as const, format: "size" as const, mm: depthMm, units: "imperial" as const, prefix: "", suffix: "" },
    };
  });
  const count = (zone: FloorCeilingServiceRow["zone"]) => rows.filter((row) => row.zone === zone).length;
  const ft = (v: number) => `units.ft(${v})`;
  const region = `region: { from: { x: ${ft(r.from.x)}, y: ${ft(r.from.y)} }, to: { x: ${ft(r.to.x)}, y: ${ft(r.to.y)} } }`;
  const x = 2 * FT, south = 17 * FT, north = 27 * FT;
  return [
    {
      type: "create_view", viewId: G954_VIEW, name: "Restroom 102, looking east", viewType: "section",
      crop: { min: { x: 0, y: 6 * FT }, max: { x: north - south, y: 14 * FT } },
      props: {
        scale: 32, discipline: "plumbing",
        hiddenCategories: ["walls", "doors_windows", "rooms", "grids"],
        section: { start: { x, y: north }, end: { x, y: south }, direction: 1, depthMm: Math.round(5 * FT), showInDisciplines: ["general"] },
      },
    },
    {
      type: "create_view", viewId: G954_TABLE, name: "Services in the floor, the riser opening and the ceiling", viewType: "schedule",
      props: {
        discipline: "plumbing",
        scheduleV2: {
          name: "SERVICES IN THE FLOOR AND THE CEILING",
          source: { kind: "static", columns: G954_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows: cells },
          columns: G954_COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "Floor depths are down from its top face. Ceiling depths are up from its underside. Depth 0 means the item reaches the face.",
            "Read from the model only. Confirm on site before cutting or coring.",
            ...(RECORDED_FLOOR_CEILING_NOT_CHECKED.length > 0
              ? [`Not checked, so look there before cutting: ${RECORDED_FLOOR_CEILING_NOT_CHECKED.map((n) => `${n.id} (${n.reason})`).join("; ")}.`]
              : []),
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: FLOOR_CEILING_SERVICES_SHEET, number: "G-954", name: "FLOOR & CEILING SERVICES", discipline: "general", group: "General", sortOrder: 954, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g954-floor-ceiling-services", ownerId: FLOOR_CEILING_SERVICES_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `BEFORE CORING OVER RESTROOM 102: ${count("floor")} ITEMS IN THE LEVEL 2 FLOOR, ${count("opening")} IN THE RISER OPENING, ${count("ceiling")} OVER THE CEILING BELOW.`, bold: true }] },
        { runs: [{ text: `checks.servicesIn(ctx, { floor: "${FLOOR_CEILING_SERVICES_FLOOR}", face: "top", ${region} }) reads through the floor slab, its openings left out. Add behind to reach into the ceiling space under it.` }] },
        { runs: [{ text: `checks.servicesIn(ctx, { ceiling: "${FLOOR_CEILING_SERVICES_CEILING}", ${region} }) reads up from the ceiling's underside to the underside of the floor over it.` }] },
        { runs: [{ text: `checks.servicesIn(ctx, { floor: "${FLOOR_CEILING_SERVICES_FLOOR}", openingAt: { x: ${ft(o.x)}, y: ${ft(o.y)} } }) reads the opening that point is in, through the floor: here the cold water riser. An opening cut earlier in the same script with building.floorOpening is read the same way, before it is approved.` }] },
        { runs: [{ text: "The read never says a circuit is off. That is a site fact. Linked models are not read yet." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g954-restroom-floor", sheetId: FLOOR_CEILING_SERVICES_SHEET, viewId: G954_VIEW, center: { x: 90, y: 150 }, scale: 32 },
    { type: "place_viewport", viewportId: "vp-g954-floor-ceiling-services", sheetId: FLOOR_CEILING_SERVICES_SHEET, viewId: G954_TABLE, center: { x: 252, y: 150 }, title: "none" },
  ];
}
