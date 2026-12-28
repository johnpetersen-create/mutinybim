// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { parseCfsDesignation } from "../cfs/cfs-section";
import { headerOf, lumberOf } from "../wood-framing/wall-framing-members";
import type { FloorJoistOverride, FloorStock } from "./floor-framing-members";

/**
 * Where a floor's framing settings are stored, and how they are read back.
 *
 * One framing set per framed floor: a `component` of category `floor_framing`
 * and class `struct.floor_framing`, naming its floor (a slab: the subfloor
 * deck). It stores only what the engineer chose: the joist stock, spacing and
 * direction, the walls and beams it bears on, girders and their posts,
 * blocking rows, and overrides. Joists, rims, headers and trimmers are worked
 * out from the floor every time they are read, and the floor's own holes are
 * its openings, so an edit to the floor reframes it. The slab is never touched.
 *
 * Text values hold at most 400 characters. Every JSON value is checked where
 * it is read; a value that can't be read is reported in words, never read as
 * empty and written back.
 */

export const FLOOR_FRAMING_CLASS = "struct.floor_framing";
export const FLOOR_FRAMING_CATEGORY = "floor_framing";

export const FLOOR_KEYS = {
  floor: "struct.floor_framing_floor_id",
  joistSize: "struct.floor_joist_size",
  joistProduct: "struct.floor_joist_product",
  rimSize: "struct.floor_rim_size",
  spacing: "struct.floor_joist_spacing_mm",
  direction: "struct.floor_joist_direction_deg",
  layoutFrom: "struct.floor_layout_from",
  supports: "struct.floor_supports",
  girders: "struct.floor_girders",
  girders2: "struct.floor_girders_2",
  headerPlies: "struct.floor_header_plies",
  trimmerPlies: "struct.floor_trimmer_plies",
  openings: "struct.floor_opening_overrides",
  blockingAtSupports: "struct.floor_blocking_at_supports",
  blockingRows: "struct.floor_blocking_rows_mm",
  bridgingRows: "struct.floor_bridging_rows_mm",
  joists: "struct.floor_joist_overrides",
  cantilevers: "struct.floor_cantilevers",
  curvedRim: "struct.floor_curved_rim",
  saved: "struct.floor_framing_saved",
} as const;
export const FLOOR_TEXT_MAX = 400;

/** The values a saved member part carries back to its floor framing set. */
export const FLOOR_PART_KEYS = { set: "struct.floor_framing_set_id", member: "struct.floor_framing_member_key" } as const;

const CLASSES = [FLOOR_FRAMING_CLASS];
const GROUP = "Floor framing";
const pset = (property: string) => ({ pset: "MutinyBIM_FloorFraming", property });
type Param = PackParameterSet["parameters"][number];
const text = (key: string, label: string, description: string, property: string, maxLength = FLOOR_TEXT_MAX): Param => ({ key, label, classes: CLASSES, valueType: "text", maxLength, group: GROUP, description, ifc: pset(property) });
const count = (key: string, label: string, description: string, property: string): Param => ({ key, label, classes: CLASSES, valueType: "quantity", kind: "dimensionless", unit: "1", group: GROUP, description, ifc: pset(property) });

/** The floor framing set's values: each one typed by a person, none designed. */
export function floorFramingParameters(): PackParameterSet["parameters"] {
  return [
    { ...text(FLOOR_KEYS.floor, "Framed floor", "Element id of the floor (slab) this framing frames. Its holes are the framed openings.", "FramedFloor", 80), copyReference: "elementId" },
    text(FLOOR_KEYS.joistSize, "Joist size", "Nominal sawn joist size as the engineer states it (2x10), or a cold-formed steel C-section (1000S162-54). Leave empty for an engineered joist and state it in Joist product.", "JoistSize", 20),
    text(FLOOR_KEYS.joistProduct, "Joist product", "An engineered joist as its maker describes it, JSON: kind (i_joist, lvl, lsl, psl, glulam), label, manufacturer, series, width_mm, depth_mm. Geometry only: no capacity is read from it.", "JoistProduct"),
    text(FLOOR_KEYS.rimSize, "Rim size", "Rim and band joist size, or steel track (1000T125-54). Unset: the joist stock.", "RimSize", 20),
    { key: FLOOR_KEYS.spacing, label: "Joist spacing", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "Joist spacing, centre to centre, as the engineer states it.", ifc: pset("JoistSpacing") },
    { key: FLOOR_KEYS.direction, label: "Joist direction", classes: CLASSES, valueType: "quantity", kind: "dimensionless", unit: "1", group: GROUP, description: "The direction the joists run in plan, degrees counter-clockwise from the model's x axis. Never inferred.", ifc: pset("JoistDirection") },
    { key: FLOOR_KEYS.layoutFrom, label: "Layout from", classes: CLASSES, valueType: "choice", choices: ["min", "max"], group: GROUP, description: "The side the joist layout is counted from: min is the edge to the right looking along the joists. Unset: min.", ifc: pset("LayoutFrom") },
    text(FLOOR_KEYS.supports, "Supports", "The walls and beams the joists bear on, as a JSON list of element ids. Never inferred: an end over nothing listed is a missing support.", "Supports"),
    text(FLOOR_KEYS.girders, "Girders", "Girders under the joists, JSON keyed by id: x, y (a point it passes through, mm), size (3-2x10), posts_mm (post centres from its start), post_size (4x4), post_base_mm (the posts' base, below the top of the joists).", "Girders"),
    text(FLOOR_KEYS.girders2, "Girders (2)", "More girders, as in the first girders field.", "Girders2"),
    count(FLOOR_KEYS.headerPlies, "Header plies", "Plies of joist stock in each header across a floor opening, as the engineer states it.", "HeaderPlies"),
    count(FLOOR_KEYS.trimmerPlies, "Trimmer plies", "Plies of joist stock in each trimmer beside a floor opening, as the engineer states it.", "TrimmerPlies"),
    text(FLOOR_KEYS.openings, "Opening overrides", "Per-opening changes, JSON keyed by hole (hole1 is the floor's first hole): header_plies, trimmer_plies, follow (true: headers follow an opening's own angled edges, inside the square frame round it).", "OpeningOverrides"),
    { key: FLOOR_KEYS.blockingAtSupports, label: "Blocking at supports", classes: CLASSES, valueType: "choice", choices: ["yes", "no"], group: GROUP, description: "Solid blocking over each interior support and girder, where the engineer specifies it. Unset: no.", ifc: pset("BlockingAtSupports") },
    text(FLOOR_KEYS.blockingRows, "Blocking rows", "Rows of solid blocking, JSON list of distances along the joists (mm) from the floor's start edge.", "BlockingRows"),
    text(FLOOR_KEYS.bridgingRows, "Bridging rows", "Rows of bridging, JSON list of distances along the joists (mm) from the floor's start edge.", "BridgingRows"),
    text(FLOOR_KEYS.joists, "Joist overrides", "Per-joist changes, JSON keyed by layout number (J5 is 5): double, skip.", "JoistOverrides"),
    text(FLOOR_KEYS.cantilevers, "Cantilevers", "Supports the joists run over to a free end, JSON keyed by the wall, beam or girder id: the least distance (mm) each joist runs back from it uncut (its backspan). Unset: an end over no support is a missing support.", "Cantilevers"),
    { key: FLOOR_KEYS.curvedRim, label: "Curved rim", classes: CLASSES, valueType: "choice", choices: ["segments"], group: GROUP, description: "How the rim along a curved edge is made, as the engineer states it. Segments: straight pieces as the edge is drawn, mitred to each other. Unset: a floor with a curved edge is not framed.", ifc: pset("CurvedRim") },
    text(FLOOR_KEYS.saved, "Saved as parts", "Written when the framing is saved as parts: a digest of what it was worked out from and how many parts were saved.", "SavedAsParts"),
  ];
}

export function floorPartParameters(partClassId: string): PackParameterSet["parameters"] {
  const classes = [partClassId];
  return [
    { key: FLOOR_PART_KEYS.set, label: "Floor framing set", classes, valueType: "text", maxLength: 80, group: GROUP, description: "Element id of the floor framing set this part was saved from.", ifc: pset("FramingSet"), copyReference: "elementId" },
    { key: FLOOR_PART_KEYS.member, label: "Floor framing member", classes, valueType: "text", maxLength: 120, group: GROUP, description: "Which member of the floor framing set this part is (its stable key: J7:wW>G1, hole1-header-a1, G1-post-2).", ifc: pset("FramingMember") },
  ];
}

export interface FloorGirderSetting {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly size: string;
  readonly postsMm: readonly number[];
  readonly postSize: string | null;
  readonly postBaseMm: number | null;
}
export interface FloorOpeningOverride { readonly headerPlies?: number; readonly trimmerPlies?: number; /** Headers along the opening's own angled edges. */ readonly follow?: boolean }

export interface FloorFramingSettings {
  readonly joist: FloorStock | null;
  readonly rim: FloorStock | null;
  readonly spacingMm: number | null;
  readonly directionDeg: number | null;
  readonly layoutFrom: "min" | "max";
  readonly supports: readonly string[];
  readonly girders: readonly FloorGirderSetting[];
  readonly headerPlies: number | null;
  readonly trimmerPlies: number | null;
  readonly openings: Readonly<Record<string, FloorOpeningOverride>>;
  readonly blockingAtSupports: boolean;
  readonly blockingRows: readonly number[];
  readonly bridgingRows: readonly number[];
  readonly joists: Readonly<Record<string, FloorJoistOverride>>;
  /** Least backspan by support or girder id. Left out when none is stated, so framing saved before still matches. */
  readonly cantilevers?: Readonly<Record<string, number>>;
  /** The rim along a curved edge is cut in straight pieces. Left out when not stated. */
  readonly curvedRim?: true;
}

export interface SavedFloorFraming { readonly signature: string; readonly count: number }

export interface ReadFloorSettings {
  readonly floorId: string | null;
  readonly settings: FloorFramingSettings;
  readonly problems: readonly string[];
  readonly saved: SavedFloorFraming | null;
  readonly savedDamaged: boolean;
}

type Values = Readonly<Record<string, unknown>>;
const valuesOf = (el: BimElement): Values => ((el as { values?: Values }).values ?? {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function isFloorFraming(el: BimElement | undefined): boolean {
  return !!el && el.kind === "component" && (el as { classId?: string }).classId === FLOOR_FRAMING_CLASS;
}

const finite = z.number().finite();
const PRODUCT = z.strictObject({
  kind: z.enum(["i_joist", "lvl", "lsl", "psl", "glulam", "rim_board"]),
  label: z.string().min(1).max(60),
  manufacturer: z.string().min(1).max(60),
  series: z.string().max(60).optional(),
  width_mm: finite.positive().max(300),
  depth_mm: finite.positive().max(1200),
});
const GIRDER = z.strictObject({
  x: finite, y: finite, size: z.string().min(1).max(30),
  posts_mm: z.array(finite.nonnegative()).max(12),
  post_size: z.string().min(1).max(20).optional(),
  post_base_mm: finite.negative().optional(),
});
const GIRDERS = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,15}$/, "a girder id is a letter then up to 15 letters, digits, - or _"), GIRDER);
const SUPPORTS = z.array(z.string().min(1).max(80)).max(16);
const ROWS = z.array(finite.positive()).max(12);
const OPENING = z.strictObject({ header_plies: z.number().int().min(1).max(4).optional(), trimmer_plies: z.number().int().min(1).max(4).optional(), follow: z.boolean().optional() });
const OPENINGS = z.record(z.string().regex(/^hole[1-9][0-9]*$/, "keys are hole1, hole2, …"), OPENING);
const JOIST = z.strictObject({ double: z.boolean().optional(), skip: z.boolean().optional() });
const JOISTS = z.record(z.string().regex(/^[1-9][0-9]*$/, "keys are joist layout numbers"), JOIST);
const CANTILEVERS = z.record(z.string().min(1).max(80), finite.positive().max(20_000));
const SAVED = z.looseObject({ signature: z.string(), count: z.number().int().nonnegative() });

/** Parse one stored JSON text value with its schema; the problem in words, naming the field. */
function readJson<T>(raw: unknown, schema: z.ZodType<T>, field: string, problems: string[]): T | null {
  const s = str(raw);
  if (!s) return null;
  let value: unknown;
  try {
    value = JSON.parse(s);
  } catch {
    problems.push(`${field} is not valid JSON`);
    return null;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    problems.push(`${field}: ${issue ? `${issue.path.join(".") || "value"} ${issue.message}` : "can't be read"}`);
    return null;
  }
  return parsed.data;
}

/** "2x10" sawn, or a built-up "3-2x10" (plies of sawn stock), as floor stock; null when it is neither. */
export function sawnStock(label: string): FloorStock | null {
  const h = headerOf(label);
  if (!h) return null;
  return { label: h.label, widthMm: h.lumber.thicknessMm, depthMm: h.lumber.depthMm, plies: h.plies, kind: "sawn" };
}

/**
 * One joist or rafter: a sawn size, or a cold-formed steel C-section by its designation (1000S162-54). A steel member is drawn as the box around it.
 * Steel track (1000T125-54) closes the ends of steel joists.
 */
export function memberStock(label: string, kinds: readonly ("stud" | "track")[] = ["stud"]): FloorStock | null {
  const l = lumberOf(label);
  if (l) return { label: l.label, widthMm: l.thicknessMm, depthMm: l.depthMm, plies: 1, kind: "sawn" };
  const c = parseCfsDesignation(label);
  if (!c.ok || !(kinds as readonly string[]).includes(c.shape.kind)) return null;
  return { label: c.shape.designation, widthMm: c.shape.flangeIn * 25.4, depthMm: c.shape.webIn * 25.4, plies: 1, kind: "cfs" };
}

const wholeIn = (v: unknown, lo: number, hi: number): number | null => { const n = num(v); return n !== null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };

export function readFloorSettings(el: BimElement): ReadFloorSettings {
  const v = valuesOf(el);
  const problems: string[] = [];
  const joistLabel = str(v[FLOOR_KEYS.joistSize]);
  const product = readJson(v[FLOOR_KEYS.joistProduct], PRODUCT, "the joist product", problems);
  let joist: FloorStock | null = null;
  if (joistLabel && product) problems.push("state the joist size or the joist product, not both");
  else if (product) joist = { label: product.label, widthMm: product.width_mm, depthMm: product.depth_mm, plies: 1, kind: product.kind, manufacturer: product.manufacturer, ...(product.series ? { series: product.series } : {}) };
  else if (joistLabel) {
    joist = memberStock(joistLabel);
    if (!joist) problems.push(`the joist size "${joistLabel}" is not a sawn size (2x6 to 2x12) or steel C-section (1000S162-54) this framing reads`);
  }
  const rimLabel = str(v[FLOOR_KEYS.rimSize]);
  let rim = joist;
  if (rimLabel) {
    rim = memberStock(rimLabel, ["stud", "track"]);
    if (!rim) problems.push(`the rim size "${rimLabel}" is not a sawn size or steel section this framing reads`);
  }
  const spacing = num(v[FLOOR_KEYS.spacing]);
  if (spacing !== null && !(spacing >= 100 && spacing <= 1220)) problems.push("the joist spacing must be from 100 to 1220 mm");
  const dirRaw = v[FLOOR_KEYS.direction];
  const dir = num(dirRaw);
  if (dirRaw !== undefined && dir === null) problems.push("the joist direction must be a number of degrees");
  const layout = str(v[FLOOR_KEYS.layoutFrom]);
  if (layout && layout !== "min" && layout !== "max") problems.push(`layout from "${layout}" must be min or max`);
  const plies = (key: string, what: string) => {
    const raw = v[key];
    const n = wholeIn(raw, 1, 4);
    if (raw !== undefined && n === null) problems.push(`${what} must be a whole number from 1 to 4`);
    return n;
  };
  const girders: FloorGirderSetting[] = [];
  for (const [key, label] of [[FLOOR_KEYS.girders, "the girders"], [FLOOR_KEYS.girders2, "the girders (2)"]] as const) {
    const g = readJson(v[key], GIRDERS, label, problems);
    for (const [id, x] of Object.entries(g ?? {})) {
      if (girders.some((o) => o.id === id)) { problems.push(`girder ${id} is stated twice`); continue; }
      girders.push({ id, x: x.x, y: x.y, size: x.size, postsMm: x.posts_mm, postSize: x.post_size ?? null, postBaseMm: x.post_base_mm ?? null });
    }
  }
  const openings: Record<string, FloorOpeningOverride> = {};
  for (const [id, o] of Object.entries(readJson(v[FLOOR_KEYS.openings], OPENINGS, "the opening overrides", problems) ?? {})) {
    openings[id] = { ...(o.header_plies !== undefined ? { headerPlies: o.header_plies } : {}), ...(o.trimmer_plies !== undefined ? { trimmerPlies: o.trimmer_plies } : {}), ...(o.follow ? { follow: true } : {}) };
  }
  const blockingRaw = str(v[FLOOR_KEYS.blockingAtSupports]);
  if (blockingRaw && blockingRaw !== "yes" && blockingRaw !== "no") problems.push(`blocking at supports "${blockingRaw}" must be yes or no`);
  const curved = str(v[FLOOR_KEYS.curvedRim]);
  if (curved && curved !== "segments") problems.push(`the curved rim "${curved}" must be segments`);
  const cantilevers = readJson(v[FLOOR_KEYS.cantilevers], CANTILEVERS, "the cantilevers", problems) ?? {};
  const supports = readJson(v[FLOOR_KEYS.supports], SUPPORTS, "the supports", problems) ?? [];
  for (const id of Object.keys(cantilevers)) if (!supports.includes(id) && !girders.some((g) => g.id === id)) problems.push(`the cantilevers name ${id}, which is not a listed support or girder`);
  const savedRaw = str(v[FLOOR_KEYS.saved]);
  const savedProblems: string[] = [];
  let saved: SavedFloorFraming | null = readJson(savedRaw, SAVED, "the saved record", savedProblems);
  // A saved record that can't be read still means the framing was saved: read as saved and out of date.
  if (!saved && savedRaw) saved = { signature: "", count: 0 };
  return {
    floorId: str(v[FLOOR_KEYS.floor]),
    settings: {
      joist,
      rim,
      spacingMm: spacing !== null && spacing >= 100 && spacing <= 1220 ? spacing : null,
      directionDeg: dir,
      layoutFrom: layout === "max" ? "max" : "min",
      supports,
      girders,
      headerPlies: plies(FLOOR_KEYS.headerPlies, "header plies"),
      trimmerPlies: plies(FLOOR_KEYS.trimmerPlies, "trimmer plies"),
      openings,
      blockingAtSupports: blockingRaw === "yes",
      blockingRows: readJson(v[FLOOR_KEYS.blockingRows], ROWS, "the blocking rows", problems) ?? [],
      bridgingRows: readJson(v[FLOOR_KEYS.bridgingRows], ROWS, "the bridging rows", problems) ?? [],
      joists: readJson(v[FLOOR_KEYS.joists], JOISTS, "the joist overrides", problems) ?? {},
      ...(Object.keys(cantilevers).length ? { cantilevers } : {}),
      ...(curved === "segments" ? { curvedRim: true as const } : {}),
    },
    problems,
    saved,
    savedDamaged: saved !== null && saved.signature === "",
  };
}

/** The required settings not stated, in words (empty when framing can run). */
export function missingFloorSettings(s: FloorFramingSettings, hasOpenings: boolean): string[] {
  const out: string[] = [];
  if (!s.joist) out.push("joist size (struct.floor_joist_size, for example 2x10) or joist product");
  if (s.spacingMm === null) out.push("joist spacing (struct.floor_joist_spacing_mm)");
  if (s.directionDeg === null) out.push("joist direction (struct.floor_joist_direction_deg)");
  if (s.supports.length === 0 && s.girders.length === 0) out.push("the walls or beams the joists bear on (struct.floor_supports)");
  if (hasOpenings && s.headerPlies === null) out.push("header plies at the floor's openings (struct.floor_header_plies)");
  if (hasOpenings && s.trimmerPlies === null) out.push("trimmer plies at the floor's openings (struct.floor_trimmer_plies)");
  return out;
}

export const encodeFloorSaved = (s: SavedFloorFraming): string => JSON.stringify({ signature: s.signature, count: s.count });

/** Settings as stored values (JSON fields compact, keys sorted), each checked against the 400-character limit. Null values clear. */
export function floorSettingValues(input: {
  readonly floorId: string;
  readonly joistSize?: string | null;
  readonly joistProduct?: { kind: string; label: string; manufacturer: string; series?: string; widthMm: number; depthMm: number } | null;
  readonly rimSize?: string | null;
  readonly spacingMm: number;
  readonly directionDeg: number;
  readonly layoutFrom?: "min" | "max";
  readonly supports: readonly string[];
  readonly girders?: readonly FloorGirderSetting[];
  readonly headerPlies?: number | null;
  readonly trimmerPlies?: number | null;
  readonly openings?: Readonly<Record<string, FloorOpeningOverride>>;
  readonly blockingAtSupports?: boolean;
  readonly blockingRows?: readonly number[];
  readonly bridgingRows?: readonly number[];
  readonly joists?: Readonly<Record<string, FloorJoistOverride>>;
  readonly cantilevers?: Readonly<Record<string, number>>;
  readonly curvedRim?: boolean;
}): { readonly values: Record<string, string | number | null> } | { readonly refused: string } {
  const sorted = <T>(o: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const r = (n: number) => Math.round(n * 10) / 10;
  const girders = [...(input.girders ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((g) => [g.id, { x: r(g.x), y: r(g.y), size: g.size, posts_mm: g.postsMm.map(r), ...(g.postSize ? { post_size: g.postSize } : {}), ...(g.postBaseMm !== null ? { post_base_mm: r(g.postBaseMm) } : {}) }] as const);
  // Whole girders packed into the two girder fields.
  const chunks: string[] = [];
  let cur: Record<string, unknown> = {};
  for (const [id, g] of girders) {
    const next = { ...cur, [id]: g };
    if (JSON.stringify(next).length <= FLOOR_TEXT_MAX) { cur = next; continue; }
    if (Object.keys(cur).length === 0) return { refused: `girder ${id} does not fit in a stored value` };
    chunks.push(JSON.stringify(cur));
    cur = { [id]: g };
  }
  if (Object.keys(cur).length) chunks.push(JSON.stringify(cur));
  if (chunks.length > 2) return { refused: "the girders do not fit in the two girder fields: state at most about six" };
  const openings = Object.fromEntries(Object.entries(sorted(input.openings ?? {})).map(([k, o]) => [k, { ...(o.headerPlies !== undefined ? { header_plies: o.headerPlies } : {}), ...(o.trimmerPlies !== undefined ? { trimmer_plies: o.trimmerPlies } : {}), ...(o.follow ? { follow: true } : {}) }]));
  const p = input.joistProduct;
  const values: Record<string, string | number | null> = {
    [FLOOR_KEYS.floor]: input.floorId,
    [FLOOR_KEYS.curvedRim]: input.curvedRim ? "segments" : null,
    [FLOOR_KEYS.joistSize]: input.joistSize ?? null,
    [FLOOR_KEYS.joistProduct]: p ? JSON.stringify({ kind: p.kind, label: p.label, manufacturer: p.manufacturer, ...(p.series ? { series: p.series } : {}), width_mm: r(p.widthMm), depth_mm: r(p.depthMm) }) : null,
    [FLOOR_KEYS.rimSize]: input.rimSize ?? null,
    [FLOOR_KEYS.spacing]: input.spacingMm,
    [FLOOR_KEYS.direction]: input.directionDeg,
    [FLOOR_KEYS.layoutFrom]: input.layoutFrom ?? null,
    [FLOOR_KEYS.supports]: JSON.stringify(input.supports),
    [FLOOR_KEYS.girders]: chunks[0] ?? null,
    [FLOOR_KEYS.girders2]: chunks[1] ?? null,
    [FLOOR_KEYS.headerPlies]: input.headerPlies ?? null,
    [FLOOR_KEYS.trimmerPlies]: input.trimmerPlies ?? null,
    [FLOOR_KEYS.openings]: Object.keys(openings).length ? JSON.stringify(openings) : null,
    [FLOOR_KEYS.blockingAtSupports]: input.blockingAtSupports === undefined ? null : input.blockingAtSupports ? "yes" : "no",
    [FLOOR_KEYS.blockingRows]: input.blockingRows?.length ? JSON.stringify(input.blockingRows.map(r)) : null,
    [FLOOR_KEYS.bridgingRows]: input.bridgingRows?.length ? JSON.stringify(input.bridgingRows.map(r)) : null,
    [FLOOR_KEYS.joists]: input.joists && Object.keys(input.joists).length ? JSON.stringify(sorted(input.joists)) : null,
    [FLOOR_KEYS.cantilevers]: input.cantilevers && Object.keys(input.cantilevers).length ? JSON.stringify(Object.fromEntries(Object.entries(sorted(input.cantilevers)).map(([k, x]) => [k, r(x)]))) : null,
  };
  for (const [k, val] of Object.entries(values)) if (typeof val === "string" && val.length > FLOOR_TEXT_MAX) return { refused: `${k} is ${val.length} characters, over the ${FLOOR_TEXT_MAX}-character limit` };
  return { values };
}

/** Every floor framing set by the floor it frames, sorted by id: the first frames it. */
export function floorSetsByFloor(elements: Readonly<Record<string, BimElement>>): Map<string, BimElement[]> {
  const out = new Map<string, BimElement[]>();
  // The kind index, reused across revisions: this runs on every edit.
  for (const el of elementsOfKind(elements, "component")) {
    if (!isFloorFraming(el)) continue;
    const id = readFloorSettings(el).floorId;
    if (!id) continue;
    const list = out.get(id);
    if (list) list.push(el);
    else out.set(id, [el]);
  }
  for (const list of out.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
