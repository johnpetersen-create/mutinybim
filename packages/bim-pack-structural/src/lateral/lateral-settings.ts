// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { sdpwsAnchorBoltsSchema, sdpwsDiaphragmSchema, sdpwsWallSchema } from "./sdpws";

/**
 * Where a lateral system's inputs are stored, and how they are read back.
 *
 * A lateral system is a `component` of category `lateral_system` and class
 * `struct.lateral_system`. It stores only what the engineer states:
 *
 * - the basis the forces and capacities are stated at (ASD or strength), with
 *   its source;
 * - each diaphragm (a floor slab or a roof), its distribution (flexible or
 *   rigid), and the story force at it in each direction for wind and seismic,
 *   each with its source, and any accidental eccentricity, with its source;
 * - each shear wall line: its direction, the diaphragm it supports, its walls
 *   and each wall's shear wall type;
 * - each shear wall type's stated values, every one with its source: allowable
 *   unit shear (wind, seismic), the greatest aspect ratio a counted segment may
 *   have, a hold-down's allowable tension, a sill anchorage's allowable unit
 *   shear, the wall's own dead load. In place of the allowable unit shear, a
 *   wood structural panel assembly with its nominal unit shear, which SDPWS
 *   2021 turns into an allowable (`sdpws.ts`);
 * - options: the dead load factor on resisting dead load, the hold-down offset
 *   from a segment's end, a collector factor, the gravity transfer set the
 *   dead load comes from;
 * - an engineer's review and the bearings it verified.
 *
 * A story force may also be worked out from the model's sizes and the pressures,
 * weights and coefficients the engineer states (`options.loads`).
 *
 * No force, coefficient, capacity or factor is ever defaulted or looked up: an
 * unstated one is not used, and that is reported. Forces are in pounds, unit
 * shears in pounds per foot, as stated. Every JSON value is checked where it
 * is read; a value that can't be read is reported in words, never read as
 * empty and written back.
 */

export const LATERAL_SYSTEM_CLASS = "struct.lateral_system";
export const LATERAL_SYSTEM_CATEGORY = "lateral_system";
/** A component's text value holds at most 400 characters; a longer value continues in numbered fields (key_2, key_3...). */
export const LATERAL_PART_MAX = 400;
/** The most a list holds across its fields. */
export const LATERAL_TEXT_MAX = 4000;
export const LATERAL_SOURCE_MAX = 160;

export const LATERAL_KEYS = {
  basis: "struct.lateral_basis",
  diaphragms: "struct.lateral_diaphragms",
  lines: "struct.lateral_lines",
  wallTypes: "struct.lateral_wall_types",
  options: "struct.lateral_options",
  review: "struct.lateral_review",
  verified: "struct.lateral_verified",
} as const;

/** Only in a guest's copy, which has none of the settings above: where the hold-downs stand, as [x, y, z] in mm. */
export const LATERAL_HOLD_DOWNS_DRAWN_KEY = "struct.lateral_hold_downs_drawn";
const drawnHoldDowns = z.array(z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]));

/** The hold-downs a guest's copy says to draw, or null when `el` states a system of its own. */
export function readDrawnHoldDowns(el: BimElement): readonly (readonly [x: number, y: number, z: number])[] | null {
  const values = el.kind === "component" ? el.values : undefined;
  const raw = values?.[LATERAL_HOLD_DOWNS_DRAWN_KEY];
  if (typeof raw !== "string" || values?.[LATERAL_KEYS.lines] !== undefined) return null;
  try {
    return drawnHoldDowns.safeParse(JSON.parse(raw)).data ?? [];
  } catch {
    return [];
  }
}

export const isLateralSystem = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === LATERAL_SYSTEM_CLASS;

const CLASSES = [LATERAL_SYSTEM_CLASS];
const GROUP = "Lateral system";
const pset = (property: string) => ({ pset: "MutinyBIM_LateralSystem", property });
type Param = PackParameterSet["parameters"][number];
/** The fields a value of at most `max` characters is stored in: the key, then key_2, key_3... */
export const lateralPartKeys = (key: string, max: number): readonly string[] => Array.from({ length: Math.ceil(max / LATERAL_PART_MAX) }, (_, i) => (i === 0 ? key : `${key}_${i + 1}`));
/** How long each value may be, across its fields. */
const MAX_OF: Readonly<Record<string, number>> = {
  [LATERAL_KEYS.basis]: LATERAL_PART_MAX, [LATERAL_KEYS.diaphragms]: LATERAL_TEXT_MAX, [LATERAL_KEYS.lines]: LATERAL_TEXT_MAX, [LATERAL_KEYS.wallTypes]: LATERAL_TEXT_MAX,
  [LATERAL_KEYS.options]: 2000, [LATERAL_KEYS.review]: 800, [LATERAL_KEYS.verified]: 1200,
};
const text = (key: string, label: string, description: string, property: string): Param[] => {
  const maxLength = MAX_OF[key] ?? LATERAL_PART_MAX;
  return lateralPartKeys(key, maxLength).map((k, i): Param => ({
    key: k, label: i === 0 ? label : `${label}, continued (${i + 1})`, classes: CLASSES, valueType: "text", maxLength: LATERAL_PART_MAX, group: GROUP,
    description: i === 0 ? `${description} Up to ${maxLength} characters; a longer value continues in the next fields.` : "Carries on from the field above.",
    ifc: pset(i === 0 ? property : `${property}${i + 1}`),
  }));
};

/** Splits a value into its fields, never at a space (a field's ends may be trimmed); unused fields are cleared. */
function splitInto(key: string, max: number, v: string, out: Record<string, string | null>): void {
  const keys = lateralPartKeys(key, max);
  let rest = v;
  for (const k of keys) {
    if (!rest) { out[k] = null; continue; }
    let cut = Math.min(rest.length, LATERAL_PART_MAX);
    while (cut < rest.length && cut > 1 && (/\s/.test(rest[cut - 1] ?? "") || /\s/.test(rest[cut] ?? ""))) cut--;
    out[k] = rest.slice(0, cut);
    rest = rest.slice(cut);
  }
}

/** The lateral system's values: each one typed by a person, none worked out. */
export function lateralSystemParameters(): PackParameterSet["parameters"] {
  return [
    ...[
    text(LATERAL_KEYS.basis, "Force basis", "JSON { basis: \"asd\" | \"strength\", source }: the level every stated force and capacity in this system is at. Nothing is converted between them.", "ForceBasis"),
    text(LATERAL_KEYS.diaphragms, "Diaphragms", "JSON list: each { id (a slab or roof), distribution (flexible | rigid | semi_rigid: the larger of the two), forces: { x?, y? } each { wind?, seismic? } as { lb, source }, eccentricity?: { ratio, source }, allowable?: { wind?, seismic? } as { plf, source } or sdpws?: the assembly, with its nominal unit shear by direction from SDPWS; chordCapacity?, collectorCapacity?: { lb, source } }.", "Diaphragms"),
    text(LATERAL_KEYS.lines, "Shear wall lines", "JSON list: each { id, direction (x | y), supports (a diaphragm id), walls: [{ wall, type, method? (perforated | ftao: the whole wall as one, by SDPWS; left out, each full-height piece on its own) }] }. Engineer-defined: nothing is inferred.", "ShearWallLines"),
    text(LATERAL_KEYS.wallTypes, "Shear wall types", "JSON object of types: { unitShear?: { wind?, seismic? } as { plf, source }, maxAspect?: { ratio, source }, holdDown?: { lb, source, product? }, sillAnchorage?: { plf, source }, wallDead?: { psf, source }, sdpws?: a wood structural panel assembly with its nominal unit shear from SDPWS Table 4.3A, in place of unitShear, and otherFace? for sheathing on both; anchorBolts?: { diameterIn, washer, source } }. Never looked up.", "ShearWallTypes"),
    text(LATERAL_KEYS.options, "Lateral options", "JSON: loads?: { wind?: { x?, y? each { wallPsf, roofPsf }, source }, seismic?: { cs, k, floorPsf, roofPsf, wallPsf?, source } } (story forces worked out from the model), deadFactor?: { factor, source }, holdDownOffsetIn?: { in, source }, collectorFactor?: { factor, source }, gravityTransfer?: an id, seismicDesignCategory?: { sdc, source }, drift?: { wind?: { maxRatio, source }, seismic?: { maxRatio, cd, ie, source } }.", "LateralOptions"),
    text(LATERAL_KEYS.review, "Engineer's review", "Written when an engineer reviews the system, JSON: by, date, source, and digests of the geometry (diaphragm outlines and holes included), forces (with the Code of Record's edition and source) and capacities (with each wall's type) reviewed. A change to any of them makes the review stale.", "Review"),
    text(LATERAL_KEYS.verified, "Verified connections", "The connections (hold-downs, anchorage, collectors, foundations) an engineer verified, as a JSON list of ids from the system's read, or [\"*\"].", "VerifiedConnections"),
    ].flat(),
  ];
}

const source = z.string().trim().min(3).max(LATERAL_SOURCE_MAX);
const lb = z.strictObject({ lb: z.number().finite().nonnegative().max(10_000_000), source });
const plf = z.strictObject({ plf: z.number().finite().positive().max(1_000_000), source });
const byKind = <T extends z.ZodTypeAny>(t: T) => z.strictObject({ wind: t.optional(), seismic: t.optional() });
const capacityLb = z.strictObject({ lb: z.number().finite().positive().max(10_000_000), source });
const ident = z.string().trim().min(1).max(200);

const basis = z.strictObject({ basis: z.enum(["asd", "strength"]), source });
const diaphragm = z.strictObject({
  id: ident,
  /** `semi_rigid`: solved as flexible and as rigid, and the larger force taken everywhere (SDPWS 4.1.7.3). */
  distribution: z.enum(["flexible", "rigid", "semi_rigid"]),
  forces: z.strictObject({ x: byKind(lb).optional(), y: byKind(lb).optional() }),
  eccentricity: z.strictObject({ ratio: z.number().finite().nonnegative().max(0.25), source }).optional(),
  allowable: byKind(plf).optional(),
  /** A wood structural panel diaphragm by SDPWS, in place of `allowable`. */
  sdpws: sdpwsDiaphragmSchema.optional(),
  /** What its chord and its collectors can carry, as the engineer states it, at the system's basis. */
  chordCapacity: capacityLb.optional(),
  collectorCapacity: capacityLb.optional(),
  /** What the strap and blocking along an opening's edge can carry past its corners, at the system's basis. */
  openingTie: capacityLb.optional(),
});
const line = z.strictObject({
  id: z.string().trim().min(1).max(24),
  direction: z.enum(["x", "y"]),
  supports: ident,
  /**
   * `method`: how a wall with openings resists. Left out, each full-height piece is its own shear wall (segmented).
   * "perforated" and "ftao" take the whole wall as one, by SDPWS 4.3.5.6 or by force transfer around its openings.
   */
  walls: z.array(z.strictObject({ wall: ident, type: z.string().trim().min(1).max(40), method: z.enum(["perforated", "ftao"]).optional() })).min(1).max(40),
});
const wallType = z.strictObject({
  unitShear: byKind(plf).optional(),
  maxAspect: z.strictObject({ ratio: z.number().finite().positive().max(20), source }).optional(),
  holdDown: z.strictObject({ lb: z.number().finite().positive().max(1_000_000), source, product: z.string().trim().min(1).max(60).optional() }).optional(),
  sillAnchorage: plf.optional(),
  wallDead: z.strictObject({ psf: z.number().finite().nonnegative().max(500), source }).optional(),
  /** A wood structural panel wall by SDPWS, in place of `unitShear`. */
  sdpws: sdpwsWallSchema.optional(),
  /** Its bolts to the foundation, for the washers SDPWS 4.3.6.4.3 asks for. Their shear is `sillAnchorage`. */
  anchorBolts: sdpwsAnchorBoltsSchema.optional(),
  /** A perforated wall's bottom plate anchorage against uplift along its full-height sheathing (SDPWS 4.3.6.4.2.1). */
  plateUplift: plf.optional(),
  /** The strap or blocking at an opening's corners in a force transfer wall. */
  openingStrap: capacityLb.optional(),
  /** Its shear leaves through toe-nails: SDPWS 4.1.10 limits them in Seismic Design Categories D to F. */
  toeNailed: z.boolean().optional(),
});
const psf = z.number().finite().nonnegative().max(500);
const face = z.strictObject({ wallPsf: psf, roofPsf: psf });
/** What the story forces are worked out from, in place of typing each (`story-forces.ts`). At the system's basis. */
const loads = z.strictObject({
  /** The net horizontal pressure on the building's projected wall and roof, for wind along x and along y. */
  wind: z.strictObject({ x: face.optional(), y: face.optional(), source }).refine((w) => w.x !== undefined || w.y !== undefined, "state x, y or both").optional(),
  /** Base shear = cs times the weight; shared by weight times height to the power k. */
  seismic: z.strictObject({ cs: z.number().finite().positive().max(3), k: z.number().finite().min(1).max(2), floorPsf: psf, roofPsf: psf, wallPsf: psf.optional(), source }).optional(),
});
const options = z.strictObject({
  loads: loads.optional(),
  deadFactor: z.strictObject({ factor: z.number().finite().nonnegative().max(1.5), source }).optional(),
  holdDownOffsetIn: z.strictObject({ in: z.number().finite().nonnegative().max(24), source }).optional(),
  collectorFactor: z.strictObject({ factor: z.number().finite().min(1).max(5), source }).optional(),
  gravityTransfer: ident.optional(),
  /** Only used where SDPWS asks for it. */
  seismicDesignCategory: z.strictObject({ sdc: z.enum(["A", "B", "C", "D", "D0", "D1", "D2", "E", "F"]), source }).optional(),
  /** The drift each story may have, as a ratio of its height. Seismic drift is Cd·δ/Ie (ASCE 7 §12.8.6), from strength-level forces. */
  drift: z.strictObject({
    wind: z.strictObject({ maxRatio: z.number().finite().positive().max(0.1), source }).optional(),
    seismic: z.strictObject({ maxRatio: z.number().finite().positive().max(0.1), cd: z.number().finite().positive().max(10), ie: z.number().finite().min(1).max(2), source }).optional(),
  }).optional(),
});
const review = z.strictObject({
  by: z.string().trim().min(2).max(80),
  date: z.string().trim().min(4).max(40),
  source,
  geometry: z.string().max(40),
  forces: z.string().max(40),
  capacities: z.string().max(40),
});
const ids = z.array(z.string().trim().min(1).max(200)).max(80);

export const lateralBasisSchema = basis;
/** Each semi-rigid diaphragm doubles the cases: every mix of flexible and rigid is solved. */
const SEMI_RIGID_MAX = 3;
export const lateralDiaphragmsSchema = z.array(diaphragm).min(1).max(8).refine((ds) => ds.filter((d) => d.distribution === "semi_rigid").length <= SEMI_RIGID_MAX, `at most ${SEMI_RIGID_MAX} diaphragms can be semi-rigid in one system`);
export const lateralLinesSchema = z.array(line).min(1).max(40);
export const lateralWallTypesSchema = z.record(z.string().trim().min(1).max(40), wallType);
export const lateralOptionsSchema = options;
export type LateralBasis = z.infer<typeof basis>;
export type LateralDiaphragmSpec = z.infer<typeof diaphragm>;
/** How a case takes a diaphragm: a semi-rigid one is flexible in one case and rigid in another. */
export const distributionIn = (d: Pick<LateralDiaphragmSpec, "id" | "distribution">, c: { readonly taken?: Readonly<Record<string, "flexible" | "rigid">> } | undefined): "flexible" | "rigid" => (d.distribution === "semi_rigid" ? c?.taken?.[d.id] ?? "flexible" : d.distribution);
export type LateralLineSpec = z.infer<typeof line>;
export type LateralWallType = z.infer<typeof wallType>;
export type LateralOptions = z.infer<typeof options>;
export type LateralLoads = z.infer<typeof loads>;
export type LateralReview = z.infer<typeof review>;
export type StatedForce = z.infer<typeof lb>;
export type StatedUnitShear = z.infer<typeof plf>;

export interface LateralSettings {
  readonly basis: LateralBasis | null;
  readonly diaphragms: readonly LateralDiaphragmSpec[];
  readonly lines: readonly LateralLineSpec[];
  readonly wallTypes: Readonly<Record<string, LateralWallType>>;
  readonly options: LateralOptions;
  readonly review: LateralReview | null;
  readonly verified: readonly string[];
}

export interface ReadLateralSettings {
  readonly settings: LateralSettings;
  /** Values that are stored but can't be read, in words. */
  readonly problems: readonly string[];
}

function parsed<T>(el: BimElement, key: string, schema: z.ZodType<T>, what: string, problems: string[]): T | undefined {
  const parts = lateralPartKeys(key, MAX_OF[key] ?? LATERAL_PART_MAX).map((k) => (el.kind === "component" ? el.values?.[k] : undefined));
  if (parts.every((p) => p === undefined || p === null || p === "")) return undefined;
  if (parts.some((p) => p !== undefined && p !== null && typeof p !== "string")) {
    problems.push(`${what} is not text`);
    return undefined;
  }
  const raw = parts.filter((p): p is string => typeof p === "string").join("");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    problems.push(`${what} is not JSON`);
    return undefined;
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    problems.push(`${what}: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}`);
    return undefined;
  }
  return r.data;
}

export function readLateralSettings(el: BimElement): ReadLateralSettings {
  const problems: string[] = [];
  return {
    settings: {
      basis: parsed(el, LATERAL_KEYS.basis, basis, "Force basis", problems) ?? null,
      diaphragms: parsed(el, LATERAL_KEYS.diaphragms, lateralDiaphragmsSchema, "Diaphragms", problems) ?? [],
      lines: parsed(el, LATERAL_KEYS.lines, lateralLinesSchema, "Shear wall lines", problems) ?? [],
      wallTypes: parsed(el, LATERAL_KEYS.wallTypes, lateralWallTypesSchema, "Shear wall types", problems) ?? {},
      options: parsed(el, LATERAL_KEYS.options, options, "Lateral options", problems) ?? {},
      review: parsed(el, LATERAL_KEYS.review, review, "Engineer's review", problems) ?? null,
      verified: parsed(el, LATERAL_KEYS.verified, ids, "Verified connections", problems) ?? [],
    },
    problems,
  };
}

export interface LateralSystemInput {
  readonly basis: LateralBasis;
  readonly diaphragms: readonly LateralDiaphragmSpec[];
  readonly lines: readonly LateralLineSpec[];
  readonly wallTypes: Readonly<Record<string, LateralWallType>>;
  readonly options?: LateralOptions;
}

/** The values to store for a system, each checked and within its limit, or why not. */
export function lateralSettingValues(s: LateralSystemInput): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const checks = [
    [LATERAL_KEYS.basis, basis, s.basis, "basis", LATERAL_PART_MAX],
    [LATERAL_KEYS.diaphragms, lateralDiaphragmsSchema, s.diaphragms, "diaphragms", LATERAL_TEXT_MAX],
    [LATERAL_KEYS.lines, lateralLinesSchema, s.lines, "lines", LATERAL_TEXT_MAX],
    [LATERAL_KEYS.wallTypes, lateralWallTypesSchema, s.wallTypes, "wallTypes", LATERAL_TEXT_MAX],
    [LATERAL_KEYS.options, options, s.options ?? {}, "options", MAX_OF[LATERAL_KEYS.options] ?? 2000],
  ] as const;
  const out: Record<string, string | null> = {};
  for (const [key, schema, value, what, max] of checks) {
    const r = (schema as z.ZodTypeAny).safeParse(value);
    if (!r.success) return { refused: `${what}: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}` };
    const v = JSON.stringify(r.data);
    if (v.length > max) return { refused: `${what} would be ${v.length} characters; at most ${max}. Shorten the sources or split the system.` };
    splitInto(key, max, v, out);
  }
  const lineIds = s.lines.map((l) => l.id);
  if (new Set(lineIds).size !== lineIds.length) return { refused: "two lines share an id: give each line its own." };
  const ds = s.diaphragms.map((d) => d.id);
  if (new Set(ds).size !== ds.length) return { refused: "a diaphragm is listed twice: its force would be counted twice." };
  for (const [id, t] of Object.entries(s.wallTypes)) if (t.unitShear && t.sdpws) return { refused: `wall type ${id} states both unitShear and sdpws: state the allowable or the assembly, not both.` };
  for (const d of s.diaphragms) if (d.allowable && d.sdpws) return { refused: `diaphragm ${d.id} states both allowable and sdpws: state the allowable or the assembly, not both.` };
  for (const d of s.diaphragms) for (const dir of ["x", "y"] as const) {
    if (d.forces[dir]?.wind && s.options?.loads?.wind?.[dir]) return { refused: `diaphragm ${d.id} states its wind force in ${dir}, and options.loads works it out: use one or the other.` };
    if (d.forces[dir]?.seismic && s.options?.loads?.seismic) return { refused: `diaphragm ${d.id} states its seismic force in ${dir}, and options.loads works it out: use one or the other.` };
  }
  for (const l of s.lines) {
    if (!ds.includes(l.supports)) return { refused: `line ${l.id} supports ${l.supports}, which is not a listed diaphragm.` };
    for (const w of l.walls) if (!s.wallTypes[w.type]) return { refused: `line ${l.id} wall ${w.wall} is type ${w.type}, which is not a stated shear wall type.` };
  }
  return { values: out };
}

export function lateralReviewValues(r: LateralReview, verified: readonly string[]): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const rv = JSON.stringify(review.parse(r));
  const vv = JSON.stringify(ids.parse([...verified]));
  if (vv.length > 1200) return { refused: "Too many verified connections to store: verify fewer by name, or all with [\"*\"]." };
  if (rv.length > 800) return { refused: "The review's by, date and source are too long to store: shorten them." };
  const values: Record<string, string | null> = {};
  splitInto(LATERAL_KEYS.review, 800, rv, values);
  splitInto(LATERAL_KEYS.verified, 1200, vv, values);
  return { values };
}
