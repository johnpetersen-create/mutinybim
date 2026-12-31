// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { levelOf } from "@permitzip/bim-kernel";
import {
  otherHostMaterial, designRoofMember, isRefused, isRoofFraming, lumberOf, memberStock, ndsBasisOf, ndsCodeOfRecord, planRoofFramingSave, planRoofFramingUnsave, readRoofSettings, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS,
  framedSurfaceOf, RAFTER_TIE_GEOMETRY_KEYS, rafterTieGeometryOf, ROOF_GEOMETRY_KEYS, roofCutList, roofFramingOf, roofMemberGeometryOf, roofMemberPasses, roofSchedule, runRafterTies, runRoofMember, roofSetsByRoof, roofSettingValues, sawnStock, savedRoofPartIds, type RoofRole,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.frameRoof / roofFraming / saveRoofFraming / unsaveRoofFraming / designRoofMember:
 * wood roof framing.
 *
 * A roof framing set names its roof and stores only what the engineer states: rafters or trusses, the
 * rafter stock and spacing, the walls or beams they bear on, the ridge (a board, or a beam on posts), the hip
 * stock, plies at openings, blocking and overrides. Common rafters, jacks, hips, the ridge, posts and
 * opening framing are worked out from the roof's planes on every read; a shed roof's holes are its
 * openings. With trusses, the listed truss parts are checked for fit and nothing is framed. Nothing is
 * sized here. designRoofMember checks one sawn member with struct.wood_roof_member under the project's
 * NDS Code of Record (2018 or 2024), from loads and design values the engineer states.
 */

export interface FrameRoofSpec {
  /** The roof to frame. Its underside is the top of the rafters. */
  readonly roof: string;
  /** Rafters framed here (the default), or trusses already placed in the model, checked for fit. */
  readonly system?: "rafters" | "trusses";
  /** Sawn rafter size: "2x8". */
  readonly rafterSize?: string;
  readonly spacing?: Measure;
  readonly layoutFrom?: "min" | "max";
  /** The walls or beams the rafters (or trusses, or a ridge beam's ends) bear on. Never inferred. */
  readonly supports: readonly string[];
  /** Where two planes meet level: a ridge board (needs ties) or a ridge beam on listed supports or posts. */
  readonly ridge?: { readonly kind: "board" | "beam"; readonly size: string; readonly posts?: readonly Measure[]; /** Posts for one ridge by its key, where joined roofs give more than one: { RB2: [...] }. */ readonly postsByRidge?: Readonly<Record<string, readonly Measure[]>>; readonly postSize?: string; readonly postBase?: Measure };
  /** Hip rafter size where two planes meet on a slope: "2x10", or "2-2x10". */
  readonly hipSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  readonly openings?: Readonly<Record<string, { readonly headerPlies?: number; readonly trimmerPlies?: number }>>;
  readonly blockingAtSupports?: boolean;
  /** Per-rafter changes by layout number: { 5: { double: true } }. */
  readonly rafters?: Readonly<Record<string, { readonly double?: boolean; readonly skip?: boolean }>>;
  /** Other roofs that meet this one in valleys (a cross gable, a dormer), framed with it: valley rafters carrying both, or the others built over this one on plates laid flat along the valleys. */
  readonly joined?: { readonly roofs: readonly string[]; readonly valley: "rafters" | "overbuilt"; readonly valleySize: string };
  /** Ties across the rafter pairs, underside this far above the wall plates; every nth pair (1 when left out). */
  readonly rafterTies?: { readonly size: string; readonly abovePlate: Measure; readonly every?: number };
  /** Ties near the ridge, top this far below the rafters' peak. They are no rafter tie. */
  readonly collarTies?: { readonly size: string; readonly belowRidge: Measure; readonly every?: number };
  /** Level members under one plane's rafters (planes are listed by structural.roofFraming), on listed supports or upright posts. */
  readonly purlins?: readonly { readonly plane: string; readonly up: Measure; readonly size: string; readonly posts?: readonly Measure[]; readonly postSize?: string; readonly postBase?: Measure }[];
  /** Purlin beams along the lines where a steep plane meets a shallower one (a gambrel, a mansard, an arched roof) or stops under a Dutch hip's gablet. Left out, the rafters sit on listed walls or beams there. */
  readonly breaks?: { readonly size: string; readonly posts?: readonly Measure[]; /** Posts for one beam by its key: { BK2: [...] }. */ readonly postsByBreak?: Readonly<Record<string, readonly Measure[]>>; readonly postSize?: string; readonly postBase?: Measure };
  /** The way the joists run on a flat plane, degrees counter-clockwise from east. */
  readonly flatDirectionDeg?: number;
  /** With system "trusses": the placed truss parts. */
  readonly trusses?: readonly string[];
  readonly id?: string;
}

export interface RoofMemberInfo {
  readonly id: string;
  readonly key: string;
  readonly role: RoofRole;
  readonly size: string;
  readonly assembly?: string;
  readonly length: Measure;
  /** Rise over run along the member. */
  readonly slope: number;
  readonly facet?: string;
  readonly openingId?: string;
  readonly bearsOn?: readonly [string, string];
  /** Horizontal, between bearing centres. */
  readonly span?: Measure;
  /** The level seat at each end; zero where it hangs. */
  readonly seats?: readonly [Measure, Measure];
  readonly heel?: Measure;
  readonly overhang?: Measure;
  /** The members or supports it crosses between its two ends. */
  readonly between?: readonly { readonly on: string; readonly at: Measure }[];
}

export interface RoofFramingInfo {
  readonly id: string;
  readonly roof: string | null;
  readonly system: "rafters" | "trusses";
  readonly complete: boolean;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly duplicateOf: string | null;
  readonly planes: readonly { readonly id: string; readonly slope: number; readonly uphillDeg: number }[];
  readonly members: readonly RoofMemberInfo[];
  readonly schedule: readonly { readonly role: RoofRole; readonly size: string; readonly count: number; readonly totalLength: Measure }[];
  readonly cutList: readonly { readonly size: string; readonly role: RoofRole; readonly length: Measure; readonly slope: number; readonly count: number }[];
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  readonly trusses: readonly { readonly part: string; readonly mark: string; readonly span: Measure; readonly plies: number; readonly supplier: string | null; readonly bearings: readonly { readonly id: string; readonly on: string | null }[] }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly openingId?: string }[];
}

export type RoofMemberDesignSpec = {
  /** The roof framing set's id, or its roof's. */
  readonly framing: string;
  /** The member's key, from structural.roofFraming: "R5-f0". */
  readonly member: string;
} & Readonly<Record<string, unknown>>;

export interface RoofMemberDesignInfo {
  readonly framing: string;
  readonly memberKey: string;
  /** Marks a roof member design for structural.saveWoodDesign. */
  readonly roof: true;
  readonly status: "passes" | "fails" | "incomplete";
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  readonly missing: readonly string[];
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
  readonly input: Readonly<Record<string, unknown>>;
}

export type RafterTieDesignSpec = {
  /** The roof framing set's id, or its roof's. */
  readonly framing: string;
  /** A rafter tie's key (RT5-RB1); the tie with the longest runs when left out. */
  readonly tie?: string;
} & Readonly<Record<string, unknown>>;

export interface RafterTieDesignInfo {
  readonly status: "passes" | "fails" | "incomplete";
  /** Pounds; null until the loads are stated. */
  readonly tieForceLb: number | null;
  readonly ridgePullLb: number | null;
  readonly rafterMomentLbFt: number | null;
  readonly checks: readonly { readonly key: string; readonly words: string; readonly utilisation: number }[];
  readonly missing: readonly string[];
  readonly notes: readonly string[];
  readonly steps: readonly { readonly label: string; readonly words: string }[];
  readonly input: Readonly<Record<string, unknown>>;
}

const FRAME_OPTIONS = knownOptionKeys<FrameRoofSpec>({
  roof: true, system: true, rafterSize: true, spacing: true, layoutFrom: true, supports: true, ridge: true, hipSize: true, headerPlies: true, trimmerPlies: true, openings: true,
  blockingAtSupports: true, rafters: true, trusses: true, id: true, joined: true, rafterTies: true, collarTies: true, purlins: true, breaks: true, flatDirectionDeg: true,
});
const JOINED_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["joined"]>>({ roofs: true, valley: true, valleySize: true });
const RAFTER_TIE_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["rafterTies"]>>({ size: true, abovePlate: true, every: true });
const COLLAR_TIE_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["collarTies"]>>({ size: true, belowRidge: true, every: true });
const PURLIN_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["purlins"]>[number]>({ plane: true, up: true, size: true, posts: true, postSize: true, postBase: true });
const BREAK_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["breaks"]>>({ size: true, posts: true, postsByBreak: true, postSize: true, postBase: true });
const RIDGE_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["ridge"]>>({ kind: true, size: true, posts: true, postsByRidge: true, postSize: true, postBase: true });

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const len = (mm: number): Measure => measure("length", mm, "mm");
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const mm = (call: string, what: string, m: Measure | undefined): number => {
  if (!m || m.kind !== "length") return fail(call, `${what} is a length such as units.ft(8).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) fail(call, `${what} is not a finite length.`);
  return v;
};
const plies = (call: string, what: string, v: number | undefined): number | undefined => {
  if (v === undefined) return undefined;
  if (!Number.isInteger(v) || v < 1 || v > 4) fail(call, `${what} is a whole number from 1 to 4.`);
  return v;
};
const isRoof = (el: BimElement | undefined): boolean => framedSurfaceOf(el) !== null;

/** The roof framing set given its id or its roof's. */
export function roofFramingElement(ctx: ScriptContext, call: string, idOrRoof: string): BimElement {
  const elements = elementsOf(ctx);
  const el = elements[idOrRoof];
  if (el && isRoofFraming(el)) return el;
  if (isRoof(el) && el) {
    const set = roofSetsByRoof(elements).get(el.id)?.[0];
    if (set) return set;
    return fail(call, `roof ${el.id} has no framing. Frame it with structural.frameRoof first.`);
  }
  return fail(call, `there is no roof framing set or roof ${idOrRoof}. Read components and roofs in the script's reads.`);
}

function info(call: string, elements: Readonly<Record<string, BimElement>>, el: BimElement, units: UnitSystem | undefined): RoofFramingInfo {
  const read = roofFramingOf(elements, el, units) ?? fail(call, `${el.id} is not a roof framing set.`);
  return {
    id: el.id, roof: read.roofId, system: read.system, complete: read.complete, saved: read.saved, stale: read.stale, duplicateOf: read.duplicateOf, planes: read.facets,
    members: read.members.map((m) => ({
      id: m.id, key: m.key, role: m.role, size: m.size, length: len(m.lengthMm), slope: m.slope,
      ...(m.assembly ? { assembly: m.assembly } : {}), ...(m.facetId ? { facet: m.facetId } : {}), ...(m.openingId ? { openingId: m.openingId } : {}),
      ...(m.bearsOn ? { bearsOn: m.bearsOn } : {}), ...(m.spanMm !== undefined ? { span: len(m.spanMm) } : {}),
      ...(m.bearingMm ? { seats: [len(m.bearingMm[0]), len(m.bearingMm[1])] as const } : {}),
      ...(m.heelMm !== undefined ? { heel: len(m.heelMm) } : {}), ...(m.overhangMm !== undefined ? { overhang: len(m.overhangMm) } : {}),
      ...(m.between ? { between: m.between.map((b) => ({ on: b.on, at: len(b.atMm) })) } : {}),
    })),
    schedule: roofSchedule(read.members).map((r) => ({ role: r.role, size: r.size, count: r.count, totalLength: len(r.totalLengthMm) })),
    cutList: roofCutList(read.members).map((r) => ({ size: r.size, role: r.role, length: len(r.lengthMm), slope: r.slope, count: r.count })),
    openings: read.openings,
    trusses: read.trusses.map((t) => ({ part: t.partId, mark: t.mark, span: len(t.spanMm), plies: t.plies, supplier: t.supplier, bearings: t.bearings.map((b) => ({ id: b.id, on: b.on })) })),
    findings: read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ...(f.openingId ? { openingId: f.openingId } : {}) })),
  };
}

export const roofFraming = {
  /**
   * Frame a roof or update its framing set. List the walls or beams supporting the rafters or trusses.
   * For rafters, state size, spacing, ridge (board or beam, size and posts), hip size, plies at openings,
   * blocking and overrides as specified. List intersecting roofs in joined. Ties and purlins are framed
   * where stated. For system "trusses", list the placed truss parts to check their fit.
   * Calling it again for a framed roof rewrites that set's settings in place (its id stays). Returns its id.
   */
  frameRoof(ctx: ScriptContext, spec: FrameRoofSpec): string {
    const call = "structural.frameRoof";
    assertKnownOptions(spec, FRAME_OPTIONS, call);
    const elements = elementsOf(ctx);
    const roof = elements[spec.roof];
    if (!roof || !isRoof(roof)) return fail(call, `there is no roof ${spec.roof}. Read roofs in the script's reads.`);
    const other = otherHostMaterial(elements, roof.id, "wood");
    if (other) fail(call, `${other.words}.`);
    const system = spec.system ?? "rafters";
    if (system !== "rafters" && system !== "trusses") fail(call, "system is rafters or trusses.");
    if (!Array.isArray(spec.supports) || spec.supports.some((s) => typeof s !== "string")) fail(call, "supports is a list of wall or beam ids.");
    for (const s of spec.supports) {
      const kind = elements[s]?.kind;
      if (kind !== "wall" && kind !== "beam") fail(call, `support ${s} is not a wall or beam in the model. Read walls and beams in the script's reads.`);
    }
    if (system === "trusses") {
      if (!spec.trusses?.length) fail(call, "with system \"trusses\", list the placed truss parts in trusses.");
      if (spec.rafterSize !== undefined || spec.ridge !== undefined || spec.hipSize !== undefined) fail(call, "with trusses, leave out rafterSize, ridge and hipSize: the trusses are the framing.");
      for (const t of spec.trusses ?? []) if (elements[t]?.kind !== "part") fail(call, `truss ${t} is not a placed part. Read parts in the script's reads.`);
    } else {
      if (spec.trusses?.length) fail(call, "trusses are listed only with system \"trusses\".");
      if (spec.rafterSize === undefined || !memberStock(spec.rafterSize)) fail(call, `give rafterSize, a sawn size (2x4 to 2x12) or steel C-section (1000S162-54)${spec.rafterSize ? `: "${spec.rafterSize}" is not one` : ""}.`);
      if (spec.spacing === undefined) fail(call, "give the rafter spacing, centre to centre.");
      if (spec.hipSize !== undefined && !(sawnStock(spec.hipSize) ?? memberStock(spec.hipSize))) fail(call, `hip size "${spec.hipSize}" is not a sawn, built-up (2x10, 2-2x10) or steel C-section size.`);
    }
    const ridge = spec.ridge;
    if (ridge) {
      assertKnownOptions(ridge, RIDGE_OPTIONS, `${call} ridge`);
      if (ridge.kind !== "board" && ridge.kind !== "beam") fail(call, "ridge.kind is board or beam.");
      if (!(sawnStock(ridge.size) ?? memberStock(ridge.size))) fail(call, `ridge size "${ridge.size}" is not a sawn, built-up (2x10, 3-2x12) or steel C-section size.`);
      if (ridge.kind === "board" && (ridge.posts?.length || ridge.postsByRidge || ridge.postSize)) fail(call, "a ridge board takes no posts: make it a beam to carry it on posts.");
      if ((ridge.posts?.length || ridge.postsByRidge) && (!ridge.postSize || ridge.postBase === undefined)) fail(call, "ridge posts need postSize (4x4, 6x6) and postBase (the world height of their base).");
    }
    const { joined, rafterTies, collarTies, purlins, breaks } = spec;
    const label = (size: string) => size.replace(/\s/g, "").toLowerCase();
    if (system === "trusses" && (joined || rafterTies || collarTies || purlins?.length || breaks)) fail(call, "with trusses, leave out joined, rafterTies, collarTies, purlins and breaks: they frame rafters.");
    if (joined) {
      assertKnownOptions(joined, JOINED_OPTIONS, `${call} joined`);
      if (!Array.isArray(joined.roofs) || !joined.roofs.length) fail(call, "joined.roofs lists the other roofs framed with this one.");
      for (const id of joined.roofs) {
        if (id === roof.id || !isRoof(elements[id])) fail(call, `joined roof ${id} is not another roof in the model. Read roofs in the script's reads.`);
        const steel = otherHostMaterial(elements, id, "wood");
        if (steel) fail(call, `${steel.words}.`);
        const other = roofSetsByRoof(elements).get(id)?.find((x) => readRoofSettings(x).roofId !== roof.id);
        if (other) fail(call, `roof ${id} is already framed by ${other.id}. Delete that set first, so the roof is framed once.`);
      }
      if (joined.valley !== "rafters" && joined.valley !== "overbuilt") fail(call, "joined.valley is rafters or overbuilt.");
      if (typeof joined.valleySize !== "string" || !sawnStock(joined.valleySize)) fail(call, `joined.valleySize "${joined.valleySize}" is not a sawn or built-up size (2x10, 2-2x10).`);
    }
    const every = (n: number | undefined) => { if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 12)) fail(call, "every is a whole number from 1 to 12."); return n ?? 1; };
    for (const [ties, options, what] of [[rafterTies, RAFTER_TIE_OPTIONS, "rafterTies"], [collarTies, COLLAR_TIE_OPTIONS, "collarTies"]] as const) {
      if (!ties) continue;
      assertKnownOptions(ties, options, `${call} ${what}`);
      if (!lumberOf(ties.size)) fail(call, `${what}.size "${ties.size}" is not a sawn size (2x4 to 2x12).`);
    }
    purlins?.forEach((x, i) => {
      assertKnownOptions(x, PURLIN_OPTIONS, `${call} purlins[${i}]`);
      if (!sawnStock(x.size)) fail(call, `purlins[${i}].size "${x.size}" is not a sawn or built-up size (2x8, 2-2x8).`);
      if (x.posts?.length && (!x.postSize || x.postBase === undefined)) fail(call, `purlins[${i}]'s posts need postSize (4x4, 6x6) and postBase (the world height of their base).`);
    });
    if (breaks) {
      assertKnownOptions(breaks, BREAK_OPTIONS, `${call} breaks`);
      if (typeof breaks.size !== "string" || !sawnStock(breaks.size)) fail(call, `breaks.size "${breaks.size}" is not a sawn or built-up size (2x10, 2-2x10).`);
      if ((breaks.posts?.length || breaks.postsByBreak) && (!breaks.postSize || breaks.postBase === undefined)) fail(call, "the posts under breaks need postSize (4x4, 6x6) and postBase (the world height of their base).");
    }
    if (spec.flatDirectionDeg !== undefined && !Number.isFinite(spec.flatDirectionDeg)) fail(call, "flatDirectionDeg is a number of degrees.");
    const encoded = roofSettingValues({
      roofId: roof.id,
      ...(spec.system ? { system } : {}),
      rafterSize: spec.rafterSize?.replace(/\s/g, "").toLowerCase() ?? null,
      spacingMm: spec.spacing === undefined ? null : r3(mm(call, "spacing", spec.spacing)),
      ...(spec.layoutFrom ? { layoutFrom: spec.layoutFrom } : {}),
      supports: spec.supports,
      ridge: ridge?.kind ?? null,
      ridgeSize: ridge?.size.replace(/\s/g, "").toLowerCase() ?? null,
      ridgePosts: ridge?.posts?.length || ridge?.postsByRidge ? { postsMm: (ridge.posts ?? []).map((p, i) => mm(call, `ridge.posts[${i}]`, p)), ...(ridge.postsByRidge ? { byRidge: Object.fromEntries(Object.entries(ridge.postsByRidge).map(([k, v]) => [k, v.map((p) => mm(call, `ridge.postsByRidge.${k}`, p))])) } : {}), postSize: ridge.postSize ?? null, postBaseZMm: ridge.postBase === undefined ? null : mm(call, "ridge.postBase", ridge.postBase) } : null,
      hipSize: spec.hipSize?.replace(/\s/g, "").toLowerCase() ?? null,
      headerPlies: plies(call, "headerPlies", spec.headerPlies) ?? null,
      trimmerPlies: plies(call, "trimmerPlies", spec.trimmerPlies) ?? null,
      openings: Object.fromEntries(Object.entries(spec.openings ?? {}).map(([k, o]) => [k, { ...(o.headerPlies !== undefined ? { headerPlies: plies(call, `${k} headerPlies`, o.headerPlies) } : {}), ...(o.trimmerPlies !== undefined ? { trimmerPlies: plies(call, `${k} trimmerPlies`, o.trimmerPlies) } : {}) }])),
      ...(spec.blockingAtSupports !== undefined ? { blockingAtSupports: spec.blockingAtSupports } : {}),
      rafters: spec.rafters ?? {},
      trusses: spec.trusses ?? [],
      ...(joined ? { joined: joined.roofs, valley: joined.valley, valleySize: label(joined.valleySize) } : {}),
      rafterTies: rafterTies ? { size: label(rafterTies.size), abovePlateMm: mm(call, "rafterTies.abovePlate", rafterTies.abovePlate), every: every(rafterTies.every) } : null,
      collarTies: collarTies ? { size: label(collarTies.size), belowRidgeMm: mm(call, "collarTies.belowRidge", collarTies.belowRidge), every: every(collarTies.every) } : null,
      breaks: breaks ? {
        size: label(breaks.size), postsMm: (breaks.posts ?? []).map((p, i) => mm(call, `breaks.posts[${i}]`, p)),
        ...(breaks.postsByBreak ? { byBreak: Object.fromEntries(Object.entries(breaks.postsByBreak).map(([k, v]) => [k, v.map((p, i) => mm(call, `breaks.postsByBreak.${k}[${i}]`, p))])) } : {}),
        postSize: breaks.postSize ?? null, postBaseZMm: breaks.postBase === undefined ? null : mm(call, "breaks.postBase", breaks.postBase),
      } : null,
      flatDirectionDeg: spec.flatDirectionDeg ?? null,
      purlins: (purlins ?? []).map((x, i) => ({
        facetId: x.plane, upMm: mm(call, `purlins[${i}].up`, x.up), size: label(x.size),
        posts: { postsMm: (x.posts ?? []).map((p, k) => mm(call, `purlins[${i}].posts[${k}]`, p)), postSize: x.postSize ?? null, postBaseZMm: x.postBase === undefined ? null : mm(call, `purlins[${i}].postBase`, x.postBase) },
      })),
    });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const values = encoded.values;
    const existing = roofSetsByRoof(elements).get(roof.id)?.[0];
    if (existing) {
      if (readRoofSettings(existing).roofId !== roof.id) fail(call, `roof ${roof.id} is framed as a joined roof by ${existing.id}. Change that set through its main roof ${readRoofSettings(existing).roofId}, or delete it first.`);
      if (spec.id !== undefined && spec.id !== existing.id) fail(call, `roof ${roof.id} is already framed by ${existing.id}. Change that set (leave id out), or delete it first.`);
      ctx.edit({ type: "set_element_values", elementIds: [existing.id], values });
      return existing.id;
    }
    const id = spec.id ?? ctx.id("roof-framing");
    const levelId = levelOf(elements, roof)?.id;
    if (!levelId) return fail(call, `roof ${roof.id} has no level.`);
    const outline = framedSurfaceOf(roof)?.footprint(roof, elements) ?? [];
    const xs = outline.map((q) => q.x);
    const ys = outline.map((q) => q.y);
    if (!xs.length) return fail(call, `roof ${roof.id} has no outline.`);
    ctx.edit({
      type: "create_element", elementId: id, levelId, kind: "component", category: ROOF_FRAMING_CATEGORY, classId: ROOF_FRAMING_CLASS,
      placement: { kind: "point", position: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, rotationDeg: 0 },
      size: { widthMm: Math.max(1, Math.round(Math.max(...xs) - Math.min(...xs))), depthMm: Math.max(1, Math.round(Math.max(...ys) - Math.min(...ys))) },
      values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** A roof's framing as it is now: planes, members with stable ids, the schedule, the cut list, openings, trusses and findings. Give the set's id or the roof's. */
  roofFraming(ctx: ScriptContext, idOrRoof: string): RoofFramingInfo {
    const el = roofFramingElement(ctx, "structural.roofFraming", idOrRoof);
    return info("structural.roofFraming", elementsOf(ctx), el, unitsOf(ctx));
  },

  /**
   * Save the rafter framing as parts, one per member with its stable id. Refused in words for incomplete framing, for a
   * duplicate set, and for trusses (already parts). Saving again replaces only this set's own parts; an unchanged roof
   * saved twice gives the same parts.
   */
  saveRoofFraming(ctx: ScriptContext, idOrRoof: string): { readonly parts: readonly string[]; readonly replaced: number } {
    const call = "structural.saveRoofFraming";
    const el = roofFramingElement(ctx, call, idOrRoof);
    const levelId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : null;
    if (!levelId) return fail(call, `${el.id} has no level.`);
    const plan = planRoofFramingSave(elementsOf(ctx), el, levelId);
    if (!plan.ok) return fail(call, plan.reason);
    for (const c of plan.commands) ctx.edit(c);
    return { parts: plan.placed, replaced: plan.replaced.length };
  },

  /** Turn saved roof framing back into derived framing: delete only this set's saved parts and clear its saved record. */
  unsaveRoofFraming(ctx: ScriptContext, idOrRoof: string): { readonly deleted: number } {
    const el = roofFramingElement(ctx, "structural.unsaveRoofFraming", idOrRoof);
    const elements = elementsOf(ctx);
    const deleted = savedRoofPartIds(elements, el.id).length;
    if (!readRoofSettings(el).saved && deleted === 0) return { deleted: 0 };
    for (const c of planRoofFramingUnsave(elements, el)) ctx.edit(c);
    return { deleted };
  },

  /**
   * The forces in a roof's framed rafter ties (struct.rafter_ties): the pull that stops the rafters pushing the walls
   * out, the moment a raised tie puts in the rafters, and under a stated net uplift the pull at the ridge that a collar
   * tie or strap takes. The framing gives the pair's shape and spacing; state down_psf for each side, load_source and
   * the capacities, each with its source. A collar tie is never counted as a rafter tie. Changes nothing in the model.
   */
  designRafterTies(ctx: ScriptContext, spec: RafterTieDesignSpec): RafterTieDesignInfo {
    const call = "structural.designRafterTies";
    const el = roofFramingElement(ctx, call, spec.framing);
    const read = roofFramingOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${el.id} is not a roof framing set.`);
    const g = rafterTieGeometryOf(read, spec.tie);
    if ("refused" in g) return fail(call, g.refused);
    const { framing: _f, tie: _t, ...mine } = spec;
    const given = RAFTER_TIE_GEOMETRY_KEYS.filter((k) => mine[k] !== undefined);
    if (given.length) fail(call, `leave out ${given.join(", ")}: the framing gives ${given.length > 1 ? "them" : "it"}.`);
    const input = { ...mine, ...g };
    const out = runRafterTies(input);
    const number = (k: string) => { const v = out.values.find((x) => x.key === k)?.value; return typeof v === "number" ? v : null; };
    const status = out.values.find((x) => x.key === "status")?.value;
    return {
      status: status === "passes" || status === "fails" ? status : "incomplete",
      tieForceLb: number("tie_force_lb"), ridgePullLb: number("ridge_pull_lb"), rafterMomentLbFt: number("rafter_moment_lbft"),
      checks: out.values.flatMap((v) => (v.key.endsWith("_utilisation") && v.key !== "max_utilisation" && typeof v.value === "number" ? [{ key: v.key.replace("_utilisation", ""), words: v.label, utilisation: v.value }] : [])),
      missing: out.issues.filter((i) => i.severity === "error").map((i) => i.message), notes: out.issues.filter((i) => i.severity !== "error").map((i) => i.message),
      steps: out.steps.map((s) => ({ label: s.label, words: s.detail })), input,
    };
  },

  /**
   * Check one sawn roof member (rafter, tail rafter, trimmer, header or ridge beam piece) with struct.wood_roof_member.
   * The horizontal span, slope, plies, size and seat come from the framing; give load_basis (horizontal or
   * along_slope), dead_plf and live_plf with load_source, the design values with design_value_source, size_factor,
   * repetitive_member, compression_edge and the deflection limits. A built-up
   * member (a ridge beam, header or doubled trimmer) is designed whole from any of its plies, so its loads are the
   * whole member's. Where an end hangs (a rafter on a ridge beam), state bearing_seat_in, the hanger's seat: the shorter
   * of it and the framing's own seat governs. Refused for hips, jacks, rafters on a ridge board and trusses. Changes nothing in the model.
   *
   */
  designRoofMember(ctx: ScriptContext, spec: RoofMemberDesignSpec): RoofMemberDesignInfo {
    const call = "structural.designRoofMember";
    if (typeof spec.member !== "string") return fail(call, "name the member to design (its key from structural.roofFraming).");
    const framing = roofFramingElement(ctx, call, spec.framing);
    const elements = elementsOf(ctx);
    const { framing: _f, member: _m, ...mine } = spec;
    const g = roofMemberGeometryOf(elements, framing, spec.member, mine.bearing_seat_in);
    if (isRefused(g)) return fail(call, g.refused);
    const given = ROOF_GEOMETRY_KEYS.filter((k) => mine[k] !== undefined && (k !== "bearing_seat_in" || !("stated_bearing_at" in g.geometry)));
    if (given.length) fail(call, `leave out ${given.join(", ")}: the framing gives ${given.length > 1 ? "them" : "it"}.`);
    if (mine.nds !== undefined) fail(call, "leave out nds: the project's confirmed NDS Code of Record gives the edition and its source.");
    const code = ndsCodeOfRecord(elements);
    const input: Record<string, unknown> = { ...mine, ...g.geometry, ...(code.ok ? { nds: { ...ndsBasisOf(code.record) } } : {}) };
    const empty = { framing: framing.id, memberKey: spec.member, roof: true as const, governing: null, maxUtilisation: null, values: {}, input };
    if (!code.ok) return { ...empty, status: "incomplete", missing: [`nds: ${code.reason}`, ...(g.bearingNeeded ? [g.bearingNeeded] : [])] };
    if (g.bearingNeeded) return { ...empty, status: "incomplete", missing: [g.bearingNeeded] };
    const d = designRoofMember(input);
    if (!d.ok) return { ...empty, status: "incomplete", missing: d.missing };
    const values: Record<string, string | number | boolean | null> = {};
    for (const x of runRoofMember(input).values) values[x.key] = typeof x.value === "object" ? JSON.stringify(x.value) : x.value;
    const util = typeof values.max_utilisation === "number" ? values.max_utilisation : null;
    return { ...empty, status: roofMemberPasses(d) ? "passes" : "fails", governing: typeof values.governing === "string" ? values.governing : null, maxUtilisation: util === null ? null : r3(util), missing: [], values };
  },
};
