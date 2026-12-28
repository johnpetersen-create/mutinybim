// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";
import { encodeStarterStamp, STARTER_TRACE_KEY, type StarterRuleSource, type StarterStampField } from "@permitzip/bim-pack-architecture";

/**
 * A-1120: a building-type starter and its rule trace (#2264). A four-bay
 * warehouse far outside the campus, as the warehouse-bay-starter example
 * builds it with clearHeight 34 ft (the one value the person gave),
 * originX/originY -2300 ft, prefix "a1120" and officeRoom false: the same
 * commands, the same ids and the same stamps, which a test holds to the
 * example's own run. The office is drawn without its room: a room here would
 * be a conditioned space the campus energy model, egress lighting and room
 * schedule count. Its walls and the warehouse stay out of the campus
 * schedules through their group.
 *
 * The sheet's schedule (`architecture.starter_trace`) is read from the
 * stamps and the elements each time it is drawn, so editing a wall's height
 * moves it from AS WRITTEN to CHANGED and undo moves it back.
 */
const FT = 304.8;
const IN = 25.4;
export const BUILDING_STARTER_PREFIX = "a1120";
/** The corner, ft east and north: the example's originX and originY. */
export const BUILDING_STARTER_ORIGIN_FT = -2300;
export const BUILDING_STARTER_BAYS = 4;
/** The one value the person gave: clear height, ft (the firm's rule says 32). */
export const BUILDING_STARTER_CLEAR_HEIGHT_FT = 34;
export const BUILDING_STARTER_SHEET = "sheet-a1120-starter";
export const BUILDING_STARTER_PLAN = "view-a1120-starter-plan";
export const BUILDING_STARTER_SCHEDULE = "view-a1120-starter-trace";
const LEVEL = "L1";
/** The warehouse's group: hidden by default, shown on A-1120's plan, and left out of the campus schedules. */
export const BUILDING_STARTER_GROUP = "group-a1120-starter";
/** Grid labels carry the prefix, as the example writes them. */
const TAG = BUILDING_STARTER_PREFIX.toUpperCase();
const GROUP = BUILDING_STARTER_GROUP;

const X0 = BUILDING_STARTER_ORIGIN_FT * FT;
const Y0 = BUILDING_STARTER_ORIGIN_FT * FT;
const r3 = (mm: number) => Math.round(mm * 1000) / 1000;

interface Rule { readonly value: number | string; readonly source: StarterRuleSource; readonly cite?: string }

/** The example's rule table, lengths in mm. */
function rules(): Readonly<Record<string, Rule>> {
  return {
    "bay.width": { value: r3(40 * FT), source: "firm" },
    "bay.depth": { value: r3(120 * FT), source: "firm" },
    "bay.clear_height": { value: r3(32 * FT), source: "firm" },
    "wall.thickness": { value: r3(8 * IN), source: "firm" },
    "dock.door_width": { value: r3(9 * FT), source: "rule_of_thumb" },
    "dock.door_height": { value: r3(10 * FT), source: "rule_of_thumb" },
    "column.size": { value: r3(12 * IN), source: "rule_of_thumb" },
    "office.width": { value: r3(20 * FT), source: "firm" },
    "office.depth": { value: r3(15 * FT), source: "firm" },
    "office.wall_height": { value: r3(10 * FT), source: "firm" },
    "partition.thickness": { value: r3(5 * IN), source: "rule_of_thumb" },
    "office.door_width": { value: r3(3 * FT), source: "rule_of_thumb" },
    "office.door_height": { value: r3(7 * FT), source: "rule_of_thumb" },
  };
}

/** The warehouse, in the order the example writes it, with each element's trace stamp. */
export function showcaseBuildingStarter(): readonly Command[] {
  const R = rules();
  const given: Readonly<Record<string, number>> = { "bay.clear_height": r3(BUILDING_STARTER_CLEAR_HEIGHT_FT * FT) };
  const rule = (key: string): Rule => {
    const r = R[key];
    if (!r) throw new Error(`A-1120: the warehouse starter has no rule ${key}`);
    return r;
  };
  const value = (key: string) => (given[key] ?? rule(key).value) as number;
  const traced = (key: string, field: StarterStampField["field"]): StarterStampField => {
    const g = given[key];
    if (g !== undefined) return { field, key, from: "given", value: g };
    const r = rule(key);
    return { field, key, from: "rule", source: r.source, ...(r.cite ? { cite: r.cite } : {}), value: r.value };
  };
  const stamps = new Map<string, StarterStampField[]>();
  const set = (id: string, field: StarterStampField["field"], key: string) => stamps.set(id, [...(stamps.get(id) ?? []), traced(key, field)]);
  const id = (what: string) => `${BUILDING_STARTER_PREFIX}-${what}`;
  const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
  const W = value("bay.width");
  const D = value("bay.depth");
  const bays = BUILDING_STARTER_BAYS;
  const out: Command[] = [];
  const wall = (what: string, from: [number, number], to: [number, number], lengthKey: string, heightKey: string, thicknessKey: string): string => {
    out.push({ type: "create_elements", idPrefix: id(what), levelId: LEVEL, points: [at(...from), at(...to)], kind: "wall", size: { thicknessMm: value(thicknessKey), heightMm: value(heightKey) } } as Command);
    const wallId = `${id(what)}-1`;
    set(wallId, "length", lengthKey);
    set(wallId, "height", heightKey);
    set(wallId, "thickness", thicknessKey);
    return wallId;
  };
  for (let i = 0; i <= bays; i++) {
    out.push({ type: "create_element", elementId: id(`grid-${i + 1}`), levelId: LEVEL, placement: { kind: "line", start: at(i * W, -3000), end: at(i * W, D + 3000) }, kind: "grid", label: `${TAG}-${i + 1}` } as Command);
  }
  for (const [n, y] of [["A", 0], ["B", D / 2], ["C", D]] as const) {
    out.push({ type: "create_element", elementId: id(`grid-${n}`), levelId: LEVEL, placement: { kind: "line", start: at(-3000, y), end: at(bays * W + 3000, y) }, kind: "grid", label: `${TAG}-${n}` } as Command);
  }
  for (let i = 0; i < bays; i++) {
    const dock = wall(`dock-wall-${i + 1}`, [i * W, 0], [(i + 1) * W, 0], "bay.width", "bay.clear_height", "wall.thickness");
    wall(`back-wall-${i + 1}`, [(i + 1) * W, D], [i * W, D], "bay.width", "bay.clear_height", "wall.thickness");
    const door = id(`dock-door-${i + 1}`);
    out.push({
      type: "create_hosted", elementId: door, kind: "opening", hostId: dock, s: W / 2 - value("dock.door_width") / 2, side: 1, openingType: "door", mark: `D${i + 1}`,
      values: { "architecture.door_operation": "ROLLINGUP" }, size: { heightMm: value("dock.door_height"), widthMm: value("dock.door_width") },
    } as Command);
    set(door, "width", "dock.door_width");
    set(door, "height", "dock.door_height");
  }
  wall("end-wall-west", [0, D], [0, 0], "bay.depth", "bay.clear_height", "wall.thickness");
  wall("end-wall-east", [bays * W, 0], [bays * W, D], "bay.depth", "bay.clear_height", "wall.thickness");
  for (let i = 1; i < bays; i++) {
    const col = id(`column-b${i + 1}`);
    out.push({ type: "create_element", elementId: col, levelId: LEVEL, placement: { kind: "point", position: at(i * W, D / 2) }, kind: "column", size: { heightMm: value("bay.clear_height"), widthMm: value("column.size"), depthMm: value("column.size") } } as Command);
    set(col, "height", "bay.clear_height");
    set(col, "width", "column.size");
    set(col, "depth", "column.size");
  }
  const OW = value("office.width");
  const OD = value("office.depth");
  wall("office-wall-east", [OW, D], [OW, D - OD], "office.depth", "office.wall_height", "partition.thickness");
  const front = wall("office-wall-south", [OW, D - OD], [0, D - OD], "office.width", "office.wall_height", "partition.thickness");
  const officeDoor = id("office-door");
  out.push({
    type: "create_hosted", elementId: officeDoor, kind: "opening", hostId: front, s: OW / 2 - value("office.door_width") / 2, side: 1, openingType: "door", mark: "O1",
    size: { heightMm: value("office.door_height"), widthMm: value("office.door_width") },
  } as Command);
  set(officeDoor, "width", "office.door_width");
  set(officeDoor, "height", "office.door_height");
  for (const [elementId, fields] of [...stamps.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    out.push({ type: "set_element_values", elementIds: [elementId], values: { [STARTER_TRACE_KEY]: encodeStarterStamp({ v: 1, starter: "warehouse_bay", fields }) } });
  }
  return out;
}

/** A-1120: the warehouse's plan, the live rule trace and a note. Run after `showcaseBuildingStarter`, with the ids it added. */
export function showcaseBuildingStarterSheet(ids: readonly string[]): readonly Command[] {
  const kind = "architecture.starter_trace";
  const SHEET = BUILDING_STARTER_SHEET;
  const span = BUILDING_STARTER_BAYS * 40 * FT;
  const depth = 120 * FT;
  return [
    { type: "create_group", groupId: GROUP, name: "A-1120 Warehouse starter", description: "A four-bay warehouse built by the warehouse starter; shown only on A-1120.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...ids], groupId: GROUP },
    {
      type: "create_view", viewId: BUILDING_STARTER_PLAN, name: "Warehouse starter: Level 1", viewType: "floor_plan",
      crop: { min: { x: X0 - 6000, y: Y0 - 6000 }, max: { x: X0 + span + 6000, y: Y0 + depth + 6000 } },
      props: { level: "Level 1", discipline: "architecture", scale: 576, groupDisplay: { [GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: BUILDING_STARTER_SCHEDULE, name: "Warehouse starter: rule trace", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 1.6 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "A-1120", name: "WAREHOUSE STARTER RULE TRACE", discipline: "architecture", group: "Architectural", sortOrder: 1120, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1120-plan", sheetId: SHEET, viewId: BUILDING_STARTER_PLAN, center: { x: 175, y: 120 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1120-trace", sheetId: SHEET, viewId: BUILDING_STARTER_SCHEDULE, center: { x: 175, y: 219 }, title: "none" },
    {
      type: "create_text_note", itemId: "note-a1120-starter", ownerId: SHEET, at: { x: 19, y: 21 }, width: 310, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A WAREHOUSE FROM A STARTER, AND WHERE EACH VALUE CAME FROM", bold: true }] },
        { runs: [{ text: "Four bays built by the warehouse starter script from a rule table: each rule says its source (the firm's standard, a code with its citation, or a rule of thumb). The person gave one value, a 34 ft nominal maximum wall and column height, and it beats the firm's 32 ft rule: its row reads GIVEN BY THE PERSON." }] },
        { runs: [{ text: "The office is drawn here without its room, so the campus energy model and room schedule don't count a demo room. Run on its own, the example also traces the office use chosen by the firm. The wall height is a maximum and does not establish clear space under the roof." }] },
        { runs: [{ text: "The trace is read from each element's stamp and the element as it is now, every time the sheet is drawn: change a wall's height and it moves from AS WRITTEN to CHANGED. Basis is the value basis each value would carry; the model doesn't store it yet. The firm values here are demo values, and nothing here claims code compliance." }] },
        { runs: [{ text: "Run it: the warehouse-bay-starter example (starters.rules, starters.begin, s.finish); starters.read gives the same rows." }] },
      ],
    },
  ];
}
