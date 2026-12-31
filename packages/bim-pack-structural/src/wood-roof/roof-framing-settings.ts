// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { lumberOf } from "../wood-framing/wall-framing-members";
import { memberStock, sawnStock } from "../wood-floor/floor-framing-settings";
import type { RoofRafterOverride, RoofStock, RoofTieInput } from "./roof-framing-members";

/**
 * Where a roof's framing settings are stored, and how they are read back.
 *
 * One framing set per framed roof: a `component` of category `roof_framing`
 * and class `struct.roof_framing`, naming its roof. It stores only what the
 * engineer chose: rafters or trusses, the rafter stock and spacing, the walls or beams
 * they bear on, the ridge (a board or a beam on posts), the hip stock, plies
 * at openings, blocking and overrides, the other roofs framed with it and how
 * their valleys are framed, ties and purlins. The rafters, jacks, hips, ridge and
 * opening framing are worked out from the roof every time they are read, and
 * a shed roof's holes are its openings, so an edit to the roof reframes it.
 * The roof is never touched.
 *
 * Text values hold at most 400 characters. Every JSON value is checked where
 * it is read; a value that can't be read is reported in words, never read as
 * empty and written back.
 */

export const ROOF_FRAMING_CLASS = "struct.roof_framing";
export const ROOF_FRAMING_CATEGORY = "roof_framing";

export const ROOF_KEYS = {
  roof: "struct.roof_framing_roof_id",
  system: "struct.roof_system",
  rafterSize: "struct.roof_rafter_size",
  spacing: "struct.roof_rafter_spacing_mm",
  layoutFrom: "struct.roof_layout_from",
  supports: "struct.roof_supports",
  ridge: "struct.roof_ridge",
  ridgeSize: "struct.roof_ridge_size",
  ridgePosts: "struct.roof_ridge_posts",
  hipSize: "struct.roof_hip_size",
  headerPlies: "struct.roof_header_plies",
  trimmerPlies: "struct.roof_trimmer_plies",
  openings: "struct.roof_opening_overrides",
  blockingAtSupports: "struct.roof_blocking_at_supports",
  rafters: "struct.roof_rafter_overrides",
  trusses: "struct.roof_trusses",
  joined: "struct.roof_joined",
  valley: "struct.roof_valley",
  valleySize: "struct.roof_valley_size",
  rafterTies: "struct.roof_rafter_ties",
  collarTies: "struct.roof_collar_ties",
  purlins: "struct.roof_purlins",
  breaks: "struct.roof_breaks",
  flatDirection: "struct.roof_flat_direction_deg",
  saved: "struct.roof_framing_saved",
} as const;
export const ROOF_TEXT_MAX = 400;

/** The values a saved member part carries back to its roof framing set. */
export const ROOF_PART_KEYS = { set: "struct.roof_framing_set_id", member: "struct.roof_framing_member_key" } as const;

const CLASSES = [ROOF_FRAMING_CLASS];
const GROUP = "Roof framing";
const pset = (property: string) => ({ pset: "MutinyBIM_RoofFraming", property });
type Param = PackParameterSet["parameters"][number];
const text = (key: string, label: string, description: string, property: string, maxLength = ROOF_TEXT_MAX): Param => ({ key, label, classes: CLASSES, valueType: "text", maxLength, group: GROUP, description, ifc: pset(property) });
const count = (key: string, label: string, description: string, property: string): Param => ({ key, label, classes: CLASSES, valueType: "quantity", kind: "dimensionless", unit: "1", group: GROUP, description, ifc: pset(property) });
const choice = (key: string, label: string, choices: string[], description: string, property: string): Param => ({ key, label, classes: CLASSES, valueType: "choice", choices, group: GROUP, description, ifc: pset(property) });

/** The roof framing set's values: each one typed by a person, none designed. */
export function roofFramingParameters(): PackParameterSet["parameters"] {
  return [
    { ...text(ROOF_KEYS.roof, "Framed roof", "Element id of the roof this framing frames. A shed roof's holes are the framed openings.", "FramedRoof", 80), copyReference: "elementId" },
    choice(ROOF_KEYS.system, "Roof system", ["rafters", "trusses"], "Rafters framed here, or manufactured trusses placed in the model and checked for fit. Unset: rafters.", "RoofSystem"),
    text(ROOF_KEYS.rafterSize, "Rafter size", "Nominal sawn rafter size as the engineer states it (2x8).", "RafterSize", 20),
    { key: ROOF_KEYS.spacing, label: "Rafter spacing", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "Rafter spacing, centre to centre, as the engineer states it.", ifc: pset("RafterSpacing") },
    choice(ROOF_KEYS.layoutFrom, "Layout from", ["min", "max"], "The end of the roof the rafter layout is counted from: min is the end nearer the model's origin. Unset: min.", "LayoutFrom"),
    text(ROOF_KEYS.supports, "Supports", "List the wall or beam ids supporting the rafters, trusses or ridge beam as a JSON array. Supports are never inferred.", "Supports"),
    choice(ROOF_KEYS.ridge, "Ridge", ["board", "beam"], "A ridge board (the rafters lean on each other; needs ties) or a structural ridge beam carried by listed supports or posts.", "Ridge"),
    text(ROOF_KEYS.ridgeSize, "Ridge size", "The ridge board or beam size (2x10, or built up: 3-2x12).", "RidgeSize", 20),
    text(ROOF_KEYS.ridgePosts, "Ridge posts", "Posts under a ridge beam, JSON: posts_mm (post centres along the ridge from its start), by_ridge (post centres for one ridge by its key, RB2), post_size (4x4, 6x6), post_base_z_mm (world z of their base).", "RidgePosts"),
    text(ROOF_KEYS.hipSize, "Hip size", "The hip rafter size (2x10, or built up: 2-2x10).", "HipSize", 20),
    count(ROOF_KEYS.headerPlies, "Header plies", "Plies of rafter stock in each header across a roof opening, as the engineer states it.", "HeaderPlies"),
    count(ROOF_KEYS.trimmerPlies, "Trimmer plies", "Plies of rafter stock in each trimmer beside a roof opening, as the engineer states it.", "TrimmerPlies"),
    text(ROOF_KEYS.openings, "Opening overrides", "Per-opening changes, JSON keyed by hole (hole1 is the roof's first hole): header_plies, trimmer_plies.", "OpeningOverrides"),
    choice(ROOF_KEYS.blockingAtSupports, "Blocking at supports", ["yes", "no"], "Solid blocking between rafters over each listed support, where the engineer specifies it. Unset: no.", "BlockingAtSupports"),
    text(ROOF_KEYS.rafters, "Rafter overrides", "Per-rafter changes, JSON keyed by layout number (R5 is 5): double, skip.", "RafterOverrides"),
    text(ROOF_KEYS.trusses, "Trusses", "Roof system trusses: the placed truss parts, as a JSON list of element ids. Checked for fit only; the truss supplier designs them.", "Trusses"),
    text(ROOF_KEYS.joined, "Joined roofs", "Other roofs framed with this one where they meet in valleys (a cross gable, a dormer), as a JSON list of element ids. This roof is the main one.", "JoinedRoofs"),
    choice(ROOF_KEYS.valley, "Valleys", ["rafters", "overbuilt"], "How joined roofs meet: valley rafters that carry the jacks of both, or the joined roof built over the main one on plates laid along the valleys.", "Valleys"),
    text(ROOF_KEYS.valleySize, "Valley size", "The valley rafter size (2x10, or built up: 2-2x10), or the size of the plate laid flat along an overbuilt valley (2x8).", "ValleySize", 20),
    text(ROOF_KEYS.rafterTies, "Rafter ties", "Ties across each rafter pair near the plates, JSON: size (2x6), above_plate_mm (underside above the wall plate), every (1 is every pair).", "RafterTies"),
    text(ROOF_KEYS.collarTies, "Collar ties", "Ties across each rafter pair near the ridge, JSON: size (2x4), below_ridge_mm (top below the rafters' peak), every. They hold the ridge together under uplift and are no rafter tie.", "CollarTies"),
    text(ROOF_KEYS.purlins, "Purlins", "Level members under one plane's rafters, JSON list: facet, up_mm (plan distance up the slope from the plane's low edge), size, posts_mm, post_size, post_base_z_mm.", "Purlins"),
    text(ROOF_KEYS.breaks, "Break beams", "Purlin beams along the lines where a steep plane meets a shallower one (a gambrel, a mansard, an arched roof) or stops under a gablet, JSON: size, posts_mm, by_break (post centres for one beam by its key, BK2), post_size, post_base_z_mm. Unset: the rafters sit on listed walls or beams there.", "BreakBeams"),
    count(ROOF_KEYS.flatDirection, "Flat roof joist direction", "The way the joists run on a flat plane, degrees counter-clockwise from east.", "FlatJoistDirection"),
    text(ROOF_KEYS.saved, "Saved as parts", "Written when the framing is saved as parts: a digest of what it was worked out from and how many parts were saved.", "SavedAsParts"),
  ];
}

export function roofPartParameters(partClassId: string): PackParameterSet["parameters"] {
  const classes = [partClassId];
  return [
    { key: ROOF_PART_KEYS.set, label: "Roof framing set", classes, valueType: "text", maxLength: 80, group: GROUP, description: "Element id of the roof framing set this part was saved from.", ifc: pset("FramingSet"), copyReference: "elementId" },
    { key: ROOF_PART_KEYS.member, label: "Roof framing member", classes, valueType: "text", maxLength: 120, group: GROUP, description: "Which member of the roof framing set this part is (its stable key: R7-f0, J3-f2, H1, RB1-2).", ifc: pset("FramingMember") },
  ];
}

export interface RoofRidgePosts { readonly postsMm: readonly number[]; /** Where there is more than one ridge: post centres by ridge key (RB2). */ readonly byRidge?: Readonly<Record<string, readonly number[]>>; readonly postSize: string | null; readonly postBaseZMm: number | null }
export interface RoofOpeningOverride { readonly headerPlies?: number; readonly trimmerPlies?: number }

export interface RoofFramingSettings {
  readonly system: "rafters" | "trusses";
  readonly rafter: RoofStock | null;
  readonly spacingMm: number | null;
  readonly layoutFrom: "min" | "max";
  readonly supports: readonly string[];
  readonly ridge: "board" | "beam" | null;
  readonly ridgeStock: RoofStock | null;
  readonly ridgePosts: RoofRidgePosts;
  readonly hip: RoofStock | null;
  readonly headerPlies: number | null;
  readonly trimmerPlies: number | null;
  readonly openings: Readonly<Record<string, RoofOpeningOverride>>;
  readonly blockingAtSupports: boolean;
  readonly rafters: Readonly<Record<string, RoofRafterOverride>>;
  readonly trusses: readonly string[];
  readonly joined: readonly string[];
  readonly valley: "rafters" | "overbuilt" | null;
  readonly valleyStock: RoofStock | null;
  readonly rafterTies: RoofTieInput | null;
  readonly collarTies: RoofTieInput | null;
  readonly purlins: readonly RoofPurlinSetting[];
  readonly breaks: RoofBreakSetting | null;
  readonly flatDirectionDeg: number | null;
}

export interface RoofBreakSetting { readonly size: string; readonly postsMm: readonly number[]; readonly byBreak?: Readonly<Record<string, readonly number[]>>; readonly postSize: string | null; readonly postBaseZMm: number | null }

export interface RoofPurlinSetting { readonly facetId: string; readonly upMm: number; readonly size: string; readonly posts: RoofRidgePosts }

export interface SavedRoofFraming { readonly signature: string; readonly count: number }

export interface ReadRoofSettings {
  readonly roofId: string | null;
  readonly settings: RoofFramingSettings;
  readonly problems: readonly string[];
  readonly saved: SavedRoofFraming | null;
  readonly savedDamaged: boolean;
}

type Values = Readonly<Record<string, unknown>>;
const valuesOf = (el: BimElement): Values => ((el as { values?: Values }).values ?? {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function isRoofFraming(el: BimElement | undefined): boolean {
  return !!el && el.kind === "component" && (el as { classId?: string }).classId === ROOF_FRAMING_CLASS;
}

const finite = z.number().finite();
const IDS = z.array(z.string().min(1).max(80)).max(16);
const TRUSSES = z.array(z.string().min(1).max(80)).max(60);
const POST_CENTRES = z.array(finite.nonnegative()).max(12);
const POSTS = z.strictObject({ posts_mm: POST_CENTRES, by_ridge: z.record(z.string().regex(/^RB[1-9]$/, "keys are ridge keys: RB1, RB2, …"), POST_CENTRES).optional(), post_size: z.string().min(1).max(20).optional(), post_base_z_mm: finite.optional() });
const OPENING = z.strictObject({ header_plies: z.number().int().min(1).max(4).optional(), trimmer_plies: z.number().int().min(1).max(4).optional() });
const OPENINGS = z.record(z.string().regex(/^hole[1-9][0-9]*$/, "keys are hole1, hole2, …"), OPENING);
const RAFTER = z.strictObject({ double: z.boolean().optional(), skip: z.boolean().optional() });
const RAFTERS = z.record(z.string().regex(/^[1-9][0-9]*$/, "keys are rafter layout numbers"), RAFTER);
const JOINED = z.array(z.string().min(1).max(80)).max(6);
const EVERY = z.number().int().min(1).max(12);
const RAFTER_TIES = z.strictObject({ size: z.string().min(1).max(20), above_plate_mm: finite.nonnegative().max(6000), every: EVERY });
const COLLAR_TIES = z.strictObject({ size: z.string().min(1).max(20), below_ridge_mm: finite.nonnegative().max(6000), every: EVERY });
const PURLINS = z.array(POSTS.omit({ by_ridge: true }).extend({ facet: z.string().min(1).max(20), up_mm: finite.positive(), size: z.string().min(1).max(20) })).max(4);
const BREAKS = POSTS.omit({ by_ridge: true }).extend({ size: z.string().min(1).max(20), by_break: z.record(z.string().regex(/^BK[1-9][0-9]?$/, "keys are break keys: BK1, BK2, …"), POST_CENTRES).optional() });
const SAVED = z.looseObject({ signature: z.string(), count: z.number().int().nonnegative() });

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

const wholeIn = (v: unknown, lo: number, hi: number): number | null => { const n = num(v); return n !== null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };

export function readRoofSettings(el: BimElement): ReadRoofSettings {
  const v = valuesOf(el);
  const problems: string[] = [];
  const oneOf = <T extends string>(key: string, what: string, allowed: readonly T[]): T | null => {
    const s = str(v[key]);
    if (s && !(allowed as readonly string[]).includes(s)) problems.push(`${what} "${s}" must be ${allowed.join(" or ")}`);
    return s && (allowed as readonly string[]).includes(s) ? (s as T) : null;
  };
  const system = oneOf(ROOF_KEYS.system, "the roof system", ["rafters", "trusses"] as const) ?? "rafters";
  const rafterLabel = str(v[ROOF_KEYS.rafterSize]);
  let rafter: RoofStock | null = null;
  if (rafterLabel) {
    rafter = memberStock(rafterLabel);
    if (!rafter) problems.push(`the rafter size "${rafterLabel}" is not a sawn size (2x4 to 2x12) or steel C-section (1000S162-54) this framing reads`);
  }
  const built = (key: string, what: string): RoofStock | null => {
    const label = str(v[key]);
    if (!label) return null;
    const stock = sawnStock(label) ?? memberStock(label);
    if (!stock) problems.push(`the ${what} "${label}" is not a sawn, built-up (2x10, 3-2x12) or steel C-section size this framing reads`);
    return stock;
  };
  const spacing = num(v[ROOF_KEYS.spacing]);
  if (spacing !== null && !(spacing >= 100 && spacing <= 1220)) problems.push("the rafter spacing must be from 100 to 1220 mm");
  const plies = (key: string, what: string) => {
    const raw = v[key];
    const n = wholeIn(raw, 1, 4);
    if (raw !== undefined && n === null) problems.push(`${what} must be a whole number from 1 to 4`);
    return n;
  };
  const openings: Record<string, RoofOpeningOverride> = {};
  for (const [id, o] of Object.entries(readJson(v[ROOF_KEYS.openings], OPENINGS, "the opening overrides", problems) ?? {})) {
    openings[id] = { ...(o.header_plies !== undefined ? { headerPlies: o.header_plies } : {}), ...(o.trimmer_plies !== undefined ? { trimmerPlies: o.trimmer_plies } : {}) };
  }
  const tie = (raw: { size: string; every: number } | null, atMm: number | undefined, what: string): RoofTieInput | null => {
    if (!raw || atMm === undefined) return null;
    const l = lumberOf(raw.size);
    if (!l) { problems.push(`the ${what} size "${raw.size}" is not a sawn size this framing reads (2x4 to 2x12)`); return null; }
    return { stock: { label: l.label, widthMm: l.thicknessMm, depthMm: l.depthMm, plies: 1, kind: "sawn" }, atMm, every: raw.every };
  };
  const rafterTies = readJson(v[ROOF_KEYS.rafterTies], RAFTER_TIES, "the rafter ties", problems);
  const collarTies = readJson(v[ROOF_KEYS.collarTies], COLLAR_TIES, "the collar ties", problems);
  const purlins = readJson(v[ROOF_KEYS.purlins], PURLINS, "the purlins", problems) ?? [];
  for (const p of purlins) if (!sawnStock(p.size)) problems.push(`the purlin size "${p.size}" is not a sawn or built-up size this framing reads (2x8, 2-2x8)`);
  const breaks = readJson(v[ROOF_KEYS.breaks], BREAKS, "the break beams", problems);
  if (breaks && !sawnStock(breaks.size)) problems.push(`the break beam size "${breaks.size}" is not a sawn or built-up size this framing reads (2x8, 2-2x8)`);
  if (v[ROOF_KEYS.flatDirection] !== undefined && num(v[ROOF_KEYS.flatDirection]) === null) problems.push("the flat roof's joist direction must be a number of degrees");
  const posts = readJson(v[ROOF_KEYS.ridgePosts], POSTS, "the ridge posts", problems);
  const blocking = oneOf(ROOF_KEYS.blockingAtSupports, "blocking at supports", ["yes", "no"] as const);
  const savedRaw = str(v[ROOF_KEYS.saved]);
  let saved: SavedRoofFraming | null = readJson(savedRaw, SAVED, "the saved record", []);
  // A saved record that can't be read still means the framing was saved: read as saved and out of date.
  if (!saved && savedRaw) saved = { signature: "", count: 0 };
  return {
    roofId: str(v[ROOF_KEYS.roof]),
    settings: {
      system,
      rafter,
      spacingMm: spacing !== null && spacing >= 100 && spacing <= 1220 ? spacing : null,
      layoutFrom: oneOf(ROOF_KEYS.layoutFrom, "layout from", ["min", "max"] as const) ?? "min",
      supports: readJson(v[ROOF_KEYS.supports], IDS, "the supports", problems) ?? [],
      ridge: oneOf(ROOF_KEYS.ridge, "the ridge", ["board", "beam"] as const),
      ridgeStock: built(ROOF_KEYS.ridgeSize, "ridge size"),
      ridgePosts: { postsMm: posts?.posts_mm ?? [], ...(posts?.by_ridge ? { byRidge: posts.by_ridge } : {}), postSize: posts?.post_size ?? null, postBaseZMm: posts?.post_base_z_mm ?? null },
      hip: built(ROOF_KEYS.hipSize, "hip size"),
      headerPlies: plies(ROOF_KEYS.headerPlies, "header plies"),
      trimmerPlies: plies(ROOF_KEYS.trimmerPlies, "trimmer plies"),
      openings,
      blockingAtSupports: blocking === "yes",
      rafters: readJson(v[ROOF_KEYS.rafters], RAFTERS, "the rafter overrides", problems) ?? {},
      trusses: readJson(v[ROOF_KEYS.trusses], TRUSSES, "the trusses", problems) ?? [],
      joined: readJson(v[ROOF_KEYS.joined], JOINED, "the joined roofs", problems) ?? [],
      valley: oneOf(ROOF_KEYS.valley, "the valleys", ["rafters", "overbuilt"] as const),
      valleyStock: built(ROOF_KEYS.valleySize, "valley size"),
      rafterTies: tie(rafterTies, rafterTies?.above_plate_mm, "rafter tie"),
      collarTies: tie(collarTies, collarTies?.below_ridge_mm, "collar tie"),
      purlins: purlins.map((p) => ({ facetId: p.facet, upMm: p.up_mm, size: p.size, posts: { postsMm: p.posts_mm, postSize: p.post_size ?? null, postBaseZMm: p.post_base_z_mm ?? null } })),
      breaks: breaks ? { size: breaks.size, postsMm: breaks.posts_mm, ...(breaks.by_break ? { byBreak: breaks.by_break } : {}), postSize: breaks.post_size ?? null, postBaseZMm: breaks.post_base_z_mm ?? null } : null,
      flatDirectionDeg: num(v[ROOF_KEYS.flatDirection]),
    },
    problems,
    saved,
    savedDamaged: saved !== null && saved.signature === "",
  };
}

/** The required settings not stated, in words (empty when framing can run). */
export function missingRoofSettings(s: RoofFramingSettings, needs: { readonly openings: boolean; readonly ridge: boolean; readonly hips: boolean; readonly valleys?: boolean }): string[] {
  const out: string[] = [];
  if (s.system === "trusses") {
    if (s.trusses.length === 0) out.push("the placed trusses (struct.roof_trusses)");
    if (s.supports.length === 0) out.push("the walls or beams the trusses bear on (struct.roof_supports)");
    return out;
  }
  if (!s.rafter) out.push("rafter size (struct.roof_rafter_size, for example 2x8)");
  if (s.spacingMm === null) out.push("rafter spacing (struct.roof_rafter_spacing_mm)");
  if (s.supports.length === 0) out.push("the walls or beams the rafters bear on (struct.roof_supports)");
  if (needs.ridge && !s.ridge) out.push("the ridge: a board or a beam (struct.roof_ridge)");
  if (needs.ridge && !s.ridgeStock) out.push("the ridge size (struct.roof_ridge_size)");
  if (needs.hips && !s.hip) out.push("the hip rafter size (struct.roof_hip_size)");
  if (needs.valleys && !s.valley) out.push("how the valleys are framed: rafters or overbuilt (struct.roof_valley)");
  if (needs.valleys && !s.valleyStock) out.push("the valley rafter or plate size (struct.roof_valley_size)");
  if (needs.openings && s.headerPlies === null) out.push("header plies at the roof's openings (struct.roof_header_plies)");
  if (needs.openings && s.trimmerPlies === null) out.push("trimmer plies at the roof's openings (struct.roof_trimmer_plies)");
  return out;
}

export const encodeRoofSaved = (s: SavedRoofFraming): string => JSON.stringify({ signature: s.signature, count: s.count });

/** Settings as stored values (JSON fields compact, keys sorted), each checked against the 400-character limit. Null values clear. */
export function roofSettingValues(input: {
  readonly roofId: string;
  readonly system?: "rafters" | "trusses";
  readonly rafterSize?: string | null;
  readonly spacingMm?: number | null;
  readonly layoutFrom?: "min" | "max";
  readonly supports: readonly string[];
  readonly ridge?: "board" | "beam" | null;
  readonly ridgeSize?: string | null;
  readonly ridgePosts?: RoofRidgePosts | null;
  readonly hipSize?: string | null;
  readonly headerPlies?: number | null;
  readonly trimmerPlies?: number | null;
  readonly openings?: Readonly<Record<string, RoofOpeningOverride>>;
  readonly blockingAtSupports?: boolean;
  readonly rafters?: Readonly<Record<string, RoofRafterOverride>>;
  readonly trusses?: readonly string[];
  readonly joined?: readonly string[];
  readonly valley?: "rafters" | "overbuilt" | null;
  readonly valleySize?: string | null;
  readonly rafterTies?: { readonly size: string; readonly abovePlateMm: number; readonly every?: number } | null;
  readonly collarTies?: { readonly size: string; readonly belowRidgeMm: number; readonly every?: number } | null;
  readonly purlins?: readonly RoofPurlinSetting[];
  readonly breaks?: RoofBreakSetting | null;
  readonly flatDirectionDeg?: number | null;
}): { readonly values: Record<string, string | number | null> } | { readonly refused: string } {
  const sorted = <T>(o: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const r = (n: number) => Math.round(n * 10) / 10;
  const openings = Object.fromEntries(Object.entries(sorted(input.openings ?? {})).map(([k, o]) => [k, { ...(o.headerPlies !== undefined ? { header_plies: o.headerPlies } : {}), ...(o.trimmerPlies !== undefined ? { trimmer_plies: o.trimmerPlies } : {}) }]));
  const p = input.ridgePosts;
  const postsJson = (x: RoofRidgePosts) => ({ posts_mm: x.postsMm.map(r), ...(x.byRidge && Object.keys(x.byRidge).length ? { by_ridge: Object.fromEntries(Object.entries(x.byRidge).map(([k, v]) => [k, v.map(r)])) } : {}), ...(x.postSize ? { post_size: x.postSize } : {}), ...(x.postBaseZMm !== null ? { post_base_z_mm: r(x.postBaseZMm) } : {}) });
  const values: Record<string, string | number | null> = {
    [ROOF_KEYS.roof]: input.roofId,
    [ROOF_KEYS.system]: input.system ?? null,
    [ROOF_KEYS.rafterSize]: input.rafterSize ?? null,
    [ROOF_KEYS.spacing]: input.spacingMm ?? null,
    [ROOF_KEYS.layoutFrom]: input.layoutFrom ?? null,
    [ROOF_KEYS.supports]: JSON.stringify(input.supports),
    [ROOF_KEYS.ridge]: input.ridge ?? null,
    [ROOF_KEYS.ridgeSize]: input.ridgeSize ?? null,
    [ROOF_KEYS.ridgePosts]: p && (p.postsMm.length || Object.keys(p.byRidge ?? {}).length || p.postSize || p.postBaseZMm !== null) ? JSON.stringify(postsJson(p)) : null,
    [ROOF_KEYS.hipSize]: input.hipSize ?? null,
    [ROOF_KEYS.headerPlies]: input.headerPlies ?? null,
    [ROOF_KEYS.trimmerPlies]: input.trimmerPlies ?? null,
    [ROOF_KEYS.openings]: Object.keys(openings).length ? JSON.stringify(openings) : null,
    [ROOF_KEYS.blockingAtSupports]: input.blockingAtSupports === undefined ? null : input.blockingAtSupports ? "yes" : "no",
    [ROOF_KEYS.rafters]: input.rafters && Object.keys(input.rafters).length ? JSON.stringify(sorted(input.rafters)) : null,
    [ROOF_KEYS.trusses]: input.trusses?.length ? JSON.stringify(input.trusses) : null,
    [ROOF_KEYS.joined]: input.joined?.length ? JSON.stringify(input.joined) : null,
    [ROOF_KEYS.valley]: input.valley ?? null,
    [ROOF_KEYS.valleySize]: input.valleySize ?? null,
    [ROOF_KEYS.rafterTies]: input.rafterTies ? JSON.stringify({ size: input.rafterTies.size, above_plate_mm: r(input.rafterTies.abovePlateMm), every: input.rafterTies.every ?? 1 }) : null,
    [ROOF_KEYS.collarTies]: input.collarTies ? JSON.stringify({ size: input.collarTies.size, below_ridge_mm: r(input.collarTies.belowRidgeMm), every: input.collarTies.every ?? 1 }) : null,
    [ROOF_KEYS.purlins]: input.purlins?.length ? JSON.stringify(input.purlins.map((x) => ({ facet: x.facetId, up_mm: r(x.upMm), size: x.size, ...postsJson(x.posts) }))) : null,
    [ROOF_KEYS.breaks]: input.breaks ? JSON.stringify({ size: input.breaks.size, posts_mm: input.breaks.postsMm.map(r), ...(input.breaks.byBreak && Object.keys(input.breaks.byBreak).length ? { by_break: Object.fromEntries(Object.entries(input.breaks.byBreak).map(([k, v]) => [k, v.map(r)])) } : {}), ...(input.breaks.postSize ? { post_size: input.breaks.postSize } : {}), ...(input.breaks.postBaseZMm !== null ? { post_base_z_mm: r(input.breaks.postBaseZMm) } : {}) }) : null,
    [ROOF_KEYS.flatDirection]: input.flatDirectionDeg ?? null,
  };
  for (const [k, val] of Object.entries(values)) if (typeof val === "string" && val.length > ROOF_TEXT_MAX) return { refused: `${k} is ${val.length} characters, over the ${ROOF_TEXT_MAX}-character limit` };
  return { values };
}

/** Every roof framing set by each roof it frames (its own and those joined to it), sorted by id: the first frames it. */
export function roofSetsByRoof(elements: Readonly<Record<string, BimElement>>): Map<string, BimElement[]> {
  const out = new Map<string, BimElement[]>();
  // The kind index, reused across revisions: this runs on every edit.
  for (const el of elementsOfKind(elements, "component")) {
    if (!isRoofFraming(el)) continue;
    const { roofId, settings } = readRoofSettings(el);
    for (const id of new Set(roofId ? [roofId, ...settings.joined] : [])) {
      const list = out.get(id);
      if (list) list.push(el);
      else out.set(id, [el]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
