// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, levelOf, sectionProjector, type BimElement, type ElementId, type FieldProvider, type LibraryRow, type ScheduleColumnDef, type ScheduleDefinitionV2, type UnitSystem } from "@permitzip/bim-kernel";
import type { FieldPathInfo, FieldResolverDef, TagStylePresetRow } from "@permitzip/bim-pack/runtime";
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { masonryWallOf, type MasonryWallRead } from "./masonry-wall-from-model";
import type { MasonryLintelPlace } from "./masonry-wall-layout";
import { masonryWallIndex, readMasonryWallSettings } from "./masonry-wall-settings";

/**
 * How a masonry lintel is named on the drawings. Tags in plans, sections and
 * elevations and the lintel schedule read the same fields of the opening it
 * spans, worked out from the lintel as laid, so they can't disagree. A
 * precast lintel's product, source and strength are never among them: they
 * stay in the wall's own schedule.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface MasonryLintelRead {
  readonly openingId: string; readonly setId: string; readonly wallId: string;
  /** As stated, or null. Nothing numbers a lintel by itself: a number that moved with the openings would name the wrong one on an issued sheet. */
  readonly mark: string | null;
  readonly place: MasonryLintelPlace; readonly thicknessIn: number;
}

/** The lintel over an opening, as its wall lays it. */
export function masonryLintelOf(elements: Elements, openingId: string, units?: UnitSystem): MasonryLintelRead | null {
  const o = elements[openingId];
  if (o?.kind !== "opening" || ("deleted" in o && o.deleted)) return null;
  const set = masonryWallIndex(elements).get(o.hostId)?.[0];
  const read = set ? masonryWallOf(elements, set, units) : null;
  const place = read?.lintels.find((p) => p.openingId === openingId);
  return read && place && read.wallId ? { openingId, setId: read.id, wallId: read.wallId, mark: place.lintelMark ?? null, place, thicknessIn: thicknessOf(read) } : null;
}
const thicknessOf = (read: MasonryWallRead) => read.settings.layout?.unit.nominalThicknessIn ?? 0;

const PATHS = [
  { path: "masonry.lintel.mark", label: "Lintel mark", heading: "MARK", example: "L1" },
  { path: "masonry.lintel.kind", label: "Lintel made of", heading: "TYPE", example: "MASONRY" },
  { path: "masonry.lintel.length", label: "Lintel length, bearings included", heading: "LENGTH", example: "4'-7 5/8\"" },
  { path: "masonry.lintel.size", label: "Lintel depth x nominal width", heading: "DEPTH X WIDTH", example: "1'-3 5/8\" x 8\"" },
  { path: "masonry.lintel.clear", label: "Lintel clear opening", heading: "CLEAR", example: "3'-4 3/8\"" },
  { path: "masonry.lintel.bearing", label: "Lintel bearing at each end", heading: "BEARING, EACH END", example: "7 5/8\"" },
  { path: "masonry.lintel.bars", label: "Lintel reinforcement", heading: "REINFORCEMENT", example: "1-NO. 5 BOTTOM" },
  { path: "masonry.lintel.schedule", label: "Sheets its lintel schedule is on", heading: "SCHEDULE", example: "S-632" },
] as const;
type Path = (typeof PATHS)[number]["path"];

const barsWords = (p: MasonryLintelPlace, say: (n: number) => string): string => {
  if (p.made.type === "precast" || !p.bars) return "BY MAKER";
  const st = p.made.stirrups;
  return [`${p.bars.count}-NO. ${p.bars.size} BOTTOM${p.made.hooked ? ", HOOKED" : ""}`, ...(st ? [`${st.topBars.count}-NO. ${st.topBars.size} TOP`, `NO. ${st.size} STIRRUPS AT ${say(st.spacingIn)}`] : [])].join(", ");
};

/** One lintel field in words; null when there is no lintel over the opening or nothing to say. */
export function masonryLintelText(elements: Elements, openingId: string, path: string, units?: UnitSystem): string | null {
  if (!PATHS.some((p) => p.path === path)) return null;
  const read = masonryLintelOf(elements, openingId, units);
  if (!read) return null;
  // Under a foot in inches alone: 7 5/8".
  const say = (n: number) => lengthText(n * 25.4, units ?? "imperial").replace(/^0'-/, "");
  const p = read.place;
  switch (path as Path) {
    case "masonry.lintel.mark": return read.mark ?? "NO MARK";
    case "masonry.lintel.kind": return p.made.type === "precast" ? "PRECAST" : "MASONRY";
    case "masonry.lintel.length": return say((p.u1 - p.u0) / 25.4);
    case "masonry.lintel.size": return `${say(p.depthIn)} x ${say(read.thicknessIn)}`;
    case "masonry.lintel.clear": return say(p.clearIn);
    case "masonry.lintel.bearing": return Math.abs(p.bearingIn[0] - p.bearingIn[1]) < 0.03 ? say(p.bearingIn[0]) : `${say(p.bearingIn[0])} AND ${say(p.bearingIn[1])}`;
    case "masonry.lintel.bars": return barsWords(p, say);
    case "masonry.lintel.schedule": return lintelScheduleSheets(elements).map((s) => s.number).join(", ") || null;
  }
}

const sheetsMemo = new WeakMap<object, readonly { readonly number: string; readonly ids: readonly string[] }[]>();
/** The sheets a schedule that lists lintel marks is placed on, in number order. */
function lintelScheduleSheets(elements: Elements): readonly { readonly number: string; readonly ids: readonly string[] }[] {
  const hit = sheetsMemo.get(elements);
  if (hit) return hit;
  const out = new Map<string, { number: string; ids: string[] }>();
  for (const vp of elementsOfKind(elements, "viewport")) {
    const view = elements[vp.viewId], sheet = elements[vp.sheetId];
    if (vp.deleted || view?.kind !== "view" || view.deleted || sheet?.kind !== "sheet" || sheet.deleted) continue;
    if (!view.props?.scheduleV2?.columns.some((c) => "path" in c && c.path === "masonry.lintel.mark")) continue;
    const row = out.get(sheet.id) ?? { number: sheet.number, ids: [sheet.id] };
    row.ids.push(vp.id, view.id);
    out.set(sheet.id, row);
  }
  const list = [...out.values()].sort((a, b) => (a.number < b.number ? -1 : 1));
  sheetsMemo.set(elements, list);
  return list;
}

const OPENINGS = ["arch.door", "arch.window", "arch.cased_opening", "arch.plain_opening"] as const;

/** Tags and templates. */
export const MASONRY_LINTEL_FIELD_RESOLVER: FieldResolverDef = {
  id: "masonry.lintel", resolveRank: 6, listRank: 31,
  paths: PATHS.map(({ path, label, example }): FieldPathInfo => ({ path, label, example, on: "class", classes: [...OPENINGS] })),
  resolve(elements, elementId, path, opts) {
    const text = masonryLintelText(elements, elementId, path, opts.unitSystem);
    return text === null ? null : { value: text, text };
  },
  reads(elements, elementId) {
    const read = masonryLintelOf(elements, elementId);
    const set = read ? elements[read.setId] : undefined;
    return read && set ? ([read.setId, ...(masonryWallOf(elements, set)?.dependsOn ?? []), ...lintelScheduleSheets(elements).flatMap((s) => s.ids)] as ElementId[]) : [];
  },
};

/** Schedules: the same words. */
export const MASONRY_LINTEL_FIELD_PROVIDER: FieldProvider = {
  id: "struct.masonry_lintels",
  fields: PATHS.map(({ path, label }) => ({
    path, label, classes: [...OPENINGS], valueType: "text", group: "Masonry lintel", writer: { kind: "none", reason: "It is laid from the wall. Change it with structural.masonryWall." },
    deps: { elementKinds: ["opening", "wall", "component", "level", "determination", ...(path === "masonry.lintel.schedule" ? (["view", "viewport", "sheet"] as const) : [])] },
    read: (el, ctx) => masonryLintelText(ctx.elements, el.id, path, ctx.unitSystem),
  })),
};

const column = (path: string, heading: string): ScheduleColumnDef => ({ id: path.replace(/\./g, "_"), kind: "field", path, heading });
export const MASONRY_LINTEL_SCHEDULE_DEFINITION: ScheduleDefinitionV2 = {
  name: "MASONRY LINTEL SCHEDULE",
  source: { kind: "classes", classes: [...OPENINGS], includeSubclasses: true },
  columns: [column(PATHS[0].path, PATHS[0].heading), column("mark", "OPENING"), ...PATHS.slice(1, 7).map((p) => column(p.path, p.heading))],
  filters: [{ path: "masonry.lintel.mark", op: "present" }],
  sort: [{ path: "masonry.lintel.mark", direction: "asc" }, { path: "mark", direction: "asc" }],
  groups: [], grandTotals: false, itemize: true,
  presentation: { kind: "list" }, display: { textSizeMm: 2.3, emptyText: "NONE" },
};

/** One row a lintel, over every masonry wall in the project. */
export const MASONRY_LINTEL_SCHEDULE: LibraryRow = {
  section: "scheduleTemplates",
  item: {
    id: "struct:schedule_template:masonry_lintel_schedule", revision: 2, key: "masonry_lintel_schedule", name: MASONRY_LINTEL_SCHEDULE_DEFINITION.name, discipline: "structure",
    description: "One row per masonry or precast lintel in the project's masonry walls: mark, the opening it spans, size, clear opening, bearing and reinforcement, as laid.",
    definition: MASONRY_LINTEL_SCHEDULE_DEFINITION,
  },
};

export const MASONRY_LINTEL_TAG_STYLE = "structural.masonry_lintel";
export const MASONRY_LINTEL_STYLE_NAME = "Masonry lintel";
export const MASONRY_LINTEL_TAG_PRESETS: readonly TagStylePresetRow[] = [
  { id: MASONRY_LINTEL_TAG_STYLE, rank: 50, preset: {
    id: MASONRY_LINTEL_TAG_STYLE, name: MASONRY_LINTEL_STYLE_NAME, trade: "structural",
    description: "For the opening under a masonry lintel: the lintel's mark (L1), size, bearing and reinforcement, and the sheet its schedule is on. The last line drops until a lintel schedule is placed.",
    lines: ["{masonry.lintel.mark}", "{masonry.lintel.size}", "{masonry.lintel.length} LONG", "BEARING {masonry.lintel.bearing}", "{masonry.lintel.bars}", "[SEE SCHEDULE {masonry.lintel.schedule}]"],
    textSizeMm: 2, box: "box", leader: true,
  } },
  { id: "structural.masonry_lintel_mark", rank: 51, preset: {
    id: "structural.masonry_lintel_mark", name: "Masonry lintel mark", trade: "structural",
    description: "For the opening under a masonry lintel: the lintel's mark alone (L1), for small scales. The rest is in the lintel schedule.",
    lines: ["{masonry.lintel.mark}"], box: "box", leader: true,
  } },
];

/** What makes two lintels the same one to build. */
const buildOf = (r: MasonryLintelRead): string => JSON.stringify([r.thicknessIn, Math.round(r.place.clearIn * 8), r.place.made]);

const marksMemo = new WeakMap<object, ReadonlyMap<string, readonly MasonryLintelRead[]>>();
function lintelsByMark(elements: Elements): ReadonlyMap<string, readonly MasonryLintelRead[]> {
  const hit = marksMemo.get(elements);
  if (hit) return hit;
  const out = new Map<string, MasonryLintelRead[]>();
  for (const sets of masonryWallIndex(elements).values()) {
    const set = sets[0];
    // Only walls that state a mark are laid here.
    if (!set || !Object.values(readMasonryWallSettings(set).settings.layout?.openings ?? {}).some((o) => o.lintelMark)) continue;
    const read = masonryWallOf(elements, set);
    for (const place of read?.lintels ?? []) if (place.lintelMark && read?.wallId) {
      out.set(place.lintelMark, [...(out.get(place.lintelMark) ?? []), { openingId: place.openingId, setId: read.id, wallId: read.wallId, mark: place.lintelMark, place, thicknessIn: thicknessOf(read) }]);
    }
  }
  marksMemo.set(elements, out);
  return out;
}

/** The other walls whose lintels carry one of this wall's marks. */
export function sameMarkSets(elements: Elements, setId: string): string[] {
  return [...new Set([...lintelsByMark(elements).values()].filter((l) => l.some((r) => r.setId === setId)).flatMap((l) => l.map((r) => r.setId)))].filter((id) => id !== setId);
}

/** Lists plain openings by their class. A project's schedule placed before they had one doesn't. */
const listsPlain = (d: ScheduleDefinitionV2): boolean => d.source.kind !== "classes" || d.source.classes.includes("arch.plain_opening");
const plainMemo = new WeakMap<object, boolean>();
/** Whether every lintel schedule the project has leaves plain openings out. */
function plainUnlisted(elements: Elements): boolean {
  const hit = plainMemo.get(elements);
  if (hit !== undefined) return hit;
  const all = elementsOfKind(elements, "view").flatMap((v) => (!v.deleted && v.props?.scheduleV2?.columns.some((c) => "path" in c && c.path === "masonry.lintel.mark") ? [v.props.scheduleV2] : []));
  const out = all.length > 0 && !all.some(listsPlain);
  plainMemo.set(elements, out);
  return out;
}

/** One mark on two different lintels sends the wrong one to site, and one over an opening no schedule lists is missing from it. */
export function lintelMarkFindings(elements: Elements, setId: string): FramingFinding[] {
  const out: FramingFinding[] = [];
  for (const [mark, all] of lintelsByMark(elements)) for (const mine of all) {
    if (mine.setId !== setId) continue;
    const o = elements[mine.openingId];
    if (o?.kind === "opening" && o.openingType === "opening" && plainUnlisted(elements)) out.push({ code: "lintel-unscheduled", severity: "warning", openingId: mine.openingId, message: `Lintel ${mark} is over ${mine.place.mark}, a plain wall opening, and the lintel schedule here lists only doors, windows and cased openings. Add plain wall openings to it, or place the schedule again from its template.` });
    const other = all.find((r) => r.openingId !== mine.openingId && buildOf(r) !== buildOf(mine));
    if (other) out.push({ code: "lintel-mark-twice", severity: "warning", openingId: mine.openingId, message: `Lintel mark ${mark} is on two different lintels, over ${mine.place.mark} and ${other.place.mark}. Give each its own mark.` });
  }
  return out;
}

export interface LintelTagPlace { readonly openingId: string; readonly at: { readonly x: number; readonly y: number }; readonly anchorPoint: { readonly x: number; readonly y: number } }
/** Paper mm: how far the tag's middle stands under the opening's head, or beside a wall seen edge on. */
const DROP_MM = 14, ASIDE_MM = 30;

/**
 * Where each lintel a section or elevation shows is tagged: in the opening
 * under it, with a leader up to its underside, or beside the wall where the
 * view cuts across it. Null when the view is neither.
 */
export function lintelTagPlaces(elements: Elements, setId: string, viewId: string): LintelTagPlace[] | null {
  const view = elements[viewId], set = elements[setId];
  const cut = view?.kind === "view" && (view.viewType === "section" || view.viewType === "elevation") ? view.props?.section : undefined;
  const read = set ? masonryWallOf(elements, set) : null;
  const wall = read?.wallId ? elements[read.wallId] : undefined;
  if (view?.kind !== "view" || !cut || !read || !wall) return null;
  const floor = (levelOf(elements, wall)?.elevationMm ?? 0) + read.baseMm;
  const { project } = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const scale = view.props?.scale ?? 48;
  return read.lintels.flatMap((p) => {
    const spot = (u: number) => { const q = read.toPlan(u, 0); return project({ x: q.x, y: q.y, z: floor + p.z0 }); };
    const [a, b] = [spot(p.u0 + p.bearingIn[0] * 25.4), spot(p.u1 - p.bearingIn[1] * 25.4)];
    // Behind the viewer, or past what the view reaches.
    if (Math.min(a.near, b.near) > 0 || Math.max(a.near, b.near) < -cut.depthMm) return [];
    const head = { x: (a.u + b.u) / 2, y: a.v };
    const across = Math.abs(a.u - b.u) < 1;
    return [{ openingId: p.openingId, anchorPoint: head, at: across ? { x: head.x + ASIDE_MM * scale, y: head.y } : { x: head.x, y: head.y - DROP_MM * scale } }];
  });
}
