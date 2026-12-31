// SPDX-License-Identifier: Apache-2.0
import { asElementId, builtinPartType, paramValue, resolveConnectors, unitSystemOf, type Command, type LengthLabel, type ModelState } from "@permitzip/bim-kernel";
import { RUN_PARTS_GROUP, RUN_PARTS_STORM_SYSTEM } from "./showcase-run-parts";

/**
 * P-167 (#447): two overflow nozzles of one type. DN-2 takes the type's 4 in.
 * connection. DN-3 states 5 in. and a longer mouth of its own, and a 5 in.
 * leader joins it. The table reads the port and the values back from the model.
 */
const SHEET = "sheet-p167-nozzle-size";
const PLAN = "view-p167-nozzles";
const TABLE = "view-p167-table";
/** Kept out of the building's own takeoff, as the P-147 study is. */
export const NOZZLE_SIZE_GROUP = "group-p167-nozzles";
const GROUP = NOZZLE_SIZE_GROUP;
export const NOZZLE_SIZE_SHOWCASE_SHEET = SHEET;
export const NOZZLE_SIZE_SHOWCASE_TABLE = TABLE;

const IN = 25.4;
const LEVEL = "L1";
const NOZZLE = "builtin:overflow-downspout-nozzle@2";
const WALL = 250;
/** Beside the parapet on P-147, whose overflow system both leaders belong to. */
const at = (x: number, y: number) => ({ x: 740_000 + x, y: 131_000 + y });
export const NOZZLE_SIZE_SHOWCASE = [
  { id: "p167-type", mark: "DN-2", x: 1_200, inches: 4, own: {} },
  { id: "p167-own", mark: "DN-3", x: 3_600, inches: 5, own: { own_connection_size: 5 * IN, own_projection: 8 * IN } },
] as const;

export function showcaseNozzleSizeParts(): Command[] {
  const entry = builtinPartType(NOZZLE);
  if (!entry) throw new Error(`Showcase P-167 needs ${NOZZLE}`);
  const wall = "p167-parapet-1";
  return [
    { type: "create_elements", idPrefix: "p167-parapet", levelId: LEVEL, points: [at(0, 0), at(4_800, 0)], kind: "wall", size: { thicknessMm: WALL, heightMm: 1_100 } },
    ...NOZZLE_SIZE_SHOWCASE.flatMap((n): Command[] => {
      const hole = n.inches * IN + 12;
      return [
        { type: "place_part", partId: n.id, typeId: NOZZLE, partType: entry.definition, levelId: LEVEL, position: at(n.x, WALL / 2), offsetMm: 500, rotationDeg: 0, mark: n.mark, values: { wall_depth: WALL, ...n.own }, host: { kind: "wall_face", elementId: wall, stationMm: n.x, side: 1 } },
        { type: "create_hosted", elementId: `${n.id}-opening`, kind: "opening", hostId: wall, s: n.x, side: 1, openingType: "opening", values: { "opening.shape": "round", "opening.sill_mm": 500 - hole / 2 }, size: { heightMm: hole, widthMm: hole } },
        {
          type: "route_run", idPrefix: `${n.id}-leader`, levelId: LEVEL, domain: "pipe", insulation: null, size: { shape: "pipe", nominalMm: Math.round(n.inches * 254) / 10, material: "cast_iron" },
          system: { id: RUN_PARTS_STORM_SYSTEM, kind: "storm", name: "Overflow storm (P-147)" }, to: { kind: "part", partId: asElementId(n.id), connectorId: "in" }, points: [at(n.x, -1_500), at(n.x, -WALL / 2)],
        },
      ];
    }),
  ];
}

const COLUMNS = [
  { key: "mark", label: "MARK" }, { key: "type", label: "TYPE'S CONNECTION" }, { key: "port", label: "PORT" },
  { key: "projection", label: "PROJECTION" }, { key: "joined", label: "LEADER JOINED" },
];

/** What each nozzle is, read back from the model: its port, not the number typed. */
export function showcaseNozzleSizeRows(model: ModelState) {
  // Keep nominal connections distinct from the measured projection. Both are
  // formatted at display time so changing the model units updates the same sheet.
  const length = (mm: unknown): LengthLabel | null => typeof mm === "number"
    ? { kind: "length", format: "size", mm, units: unitSystemOf(model), prefix: "", suffix: "" } : null;
  return NOZZLE_SIZE_SHOWCASE.map(({ id, mark }) => {
    const part = model.elements[id];
    const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`Showcase P-167: ${id} is missing`);
    const linked = model.elements[part.links?.in?.elementId ?? ""];
    const port = resolveConnectors(type.definition, part.values)[0];
    const leader = linked?.kind === "run_segment" && linked.size.shape === "pipe" ? linked.size : null;
    const connection = (mm: unknown) => leader && typeof mm === "number"
      ? { kind: "run_size" as const, size: { ...leader, nominalMm: mm } } : length(mm);
    return {
      mark, type: connection(type.definition.typeValues.connection_size), port: connection(port?.diameter),
      projection: length(paramValue(type.definition, part.values, "nozzle_projection")),
      joined: leader ? { kind: "run_size" as const, size: leader } : null,
    };
  });
}

/** The plan, the table and sheet P-167. Run after `showcaseNozzleSizeParts`. */
export function showcaseNozzleSizeSheet(model: ModelState): Command[] {
  const ids = Object.values(model.elements).filter((e) => e.id.startsWith("p167-") && (e.kind === "run_segment" || e.kind === "run_fitting" || e.kind === "part" || e.kind === "wall" || e.kind === "opening")).map((e) => e.id);
  const table = "Overflow nozzles of one type";
  return [
    { type: "create_group", groupId: GROUP, name: "Overflow nozzles on P-167", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    { type: "create_sheet", sheetId: SHEET, number: "P-167", name: "OVERFLOW NOZZLES", discipline: "plumbing", group: "Plumbing", sortOrder: 767, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_view", viewId: PLAN, name: "Overflow leaders through a parapet", viewType: "floor_plan", crop: { min: at(-300, -1_700), max: at(5_100, 700) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, viewDepthMm: 3_500, showLineCodes: true, detailLevel: "fine", groupDisplay: { [GROUP]: "show", [RUN_PARTS_GROUP]: "hide" } },
    },
    {
      type: "create_view", viewId: TABLE, name: table, viewType: "schedule",
      props: {
        discipline: "plumbing",
        scheduleV2: {
          name: table, source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: showcaseNozzleSizeRows(model) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: 38 })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.4, emptyText: "—" },
        },
      },
    },
    {
      type: "create_text_note", itemId: "note-p167-nozzle-size", ownerId: SHEET, at: { x: 19, y: 19 }, width: 318, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ONE NOZZLE'S SIZE, WITHOUT EDITING ITS TYPE", bold: true }] },
        { runs: [{ text: "DN-2 and DN-3 are the same generic type. DN-2 takes the type's connection. DN-3 has a larger connection, a longer mouth and a matching leader. The port, the shape and the values all read the same number." }] },
        { runs: [{ text: "Script: plumbing.placeRoofScupper(ctx, { kind: \"nozzle\", connection: units.in(5), projection: units.in(8), ... }). See the overflow-nozzle-size example. Not checked: overflow height, flow, flashing." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-p167-plan", sheetId: SHEET, viewId: PLAN, center: { x: 180, y: 112 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-p167-table", sheetId: SHEET, viewId: TABLE, center: { x: 180, y: 220 }, title: "none" },
  ];
}
