// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { surfaceFaceRow } from "@permitzip/bim-kernel";
import {
  designRoofMember, isRefused, isRoofFraming, memberStock, ndsBasisOf, ndsCodeOfRecord, planRoofFramingSave, planRoofFramingUnsave, readRoofSettings, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS,
  ROOF_GEOMETRY_KEYS, roofCutList, roofFramingOf, roofMemberGeometryOf, roofMemberPasses, roofSchedule, runRoofMember, roofSetsByRoof, roofSettingValues, sawnStock, savedRoofPartIds, type RoofRole,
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
 * rafter stock and spacing, the walls they bear on, the ridge (a board, or a beam on posts), the hip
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
  /** The walls the rafters (or trusses, or a ridge beam's ends) bear on. Never inferred. */
  readonly supports: readonly string[];
  /** Where two planes meet level: a ridge board (needs ties) or a ridge beam on walls and posts. */
  readonly ridge?: { readonly kind: "board" | "beam"; readonly size: string; readonly posts?: readonly Measure[]; readonly postSize?: string; readonly postBase?: Measure };
  /** Hip rafter size where two planes meet on a slope: "2x10", or "2-2x10". */
  readonly hipSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  readonly openings?: Readonly<Record<string, { readonly headerPlies?: number; readonly trimmerPlies?: number }>>;
  readonly blockingAtSupports?: boolean;
  /** Per-rafter changes by layout number: { 5: { double: true } }. */
  readonly rafters?: Readonly<Record<string, { readonly double?: boolean; readonly skip?: boolean }>>;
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

const FRAME_OPTIONS = knownOptionKeys<FrameRoofSpec>({
  roof: true, system: true, rafterSize: true, spacing: true, layoutFrom: true, supports: true, ridge: true, hipSize: true, headerPlies: true, trimmerPlies: true, openings: true,
  blockingAtSupports: true, rafters: true, trusses: true, id: true,
});
const RIDGE_OPTIONS = knownOptionKeys<NonNullable<FrameRoofSpec["ridge"]>>({ kind: true, size: true, posts: true, postSize: true, postBase: true });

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
const isRoof = (el: BimElement | undefined): boolean => !!el && surfaceFaceRow(el.kind)?.role === "roof";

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
    })),
    schedule: roofSchedule(read.members).map((r) => ({ role: r.role, size: r.size, count: r.count, totalLength: len(r.totalLengthMm) })),
    cutList: roofCutList(read.members).map((r) => ({ size: r.size, role: r.role, length: len(r.lengthMm), slope: r.slope, count: r.count })),
    openings: read.openings,
    trusses: read.trusses.map((t) => ({ part: t.partId, mark: t.mark, span: len(t.spanMm), plies: t.plies, supplier: t.supplier, bearings: t.bearings })),
    findings: read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ...(f.openingId ? { openingId: f.openingId } : {}) })),
  };
}

export const roofFraming = {
  /**
   * Frame a roof, or change its framing: one framing set per roof. State the rafter size and spacing and the walls
   * they bear on; the ridge (board or beam, its size, its posts), the hip size, plies at openings, blocking and
   * overrides as the engineer specifies. Or give system "trusses" with the placed truss parts, to check their fit.
   * Calling it again for a framed roof rewrites that set's settings in place (its id stays). Returns its id.
   */
  frameRoof(ctx: ScriptContext, spec: FrameRoofSpec): string {
    const call = "structural.frameRoof";
    assertKnownOptions(spec, FRAME_OPTIONS, call);
    const elements = elementsOf(ctx);
    const roof = elements[spec.roof];
    if (!roof || !isRoof(roof)) return fail(call, `there is no roof ${spec.roof}. Read roofs in the script's reads.`);
    const system = spec.system ?? "rafters";
    if (system !== "rafters" && system !== "trusses") fail(call, "system is rafters or trusses.");
    if (!Array.isArray(spec.supports) || spec.supports.some((s) => typeof s !== "string")) fail(call, "supports is a list of wall ids.");
    for (const s of spec.supports) if (elements[s]?.kind !== "wall") fail(call, `support ${s} is not a wall in the model. Read walls in the script's reads.`);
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
      if (ridge.kind === "board" && (ridge.posts?.length || ridge.postSize)) fail(call, "a ridge board takes no posts: make it a beam to carry it on posts.");
      if (ridge.posts?.length && (!ridge.postSize || ridge.postBase === undefined)) fail(call, "ridge posts need postSize (4x4, 6x6) and postBase (the world height of their base).");
    }
    const encoded = roofSettingValues({
      roofId: roof.id,
      ...(spec.system ? { system } : {}),
      rafterSize: spec.rafterSize?.replace(/\s/g, "").toLowerCase() ?? null,
      spacingMm: spec.spacing === undefined ? null : r3(mm(call, "spacing", spec.spacing)),
      ...(spec.layoutFrom ? { layoutFrom: spec.layoutFrom } : {}),
      supports: spec.supports,
      ridge: ridge?.kind ?? null,
      ridgeSize: ridge?.size.replace(/\s/g, "").toLowerCase() ?? null,
      ridgePosts: ridge?.posts?.length ? { postsMm: ridge.posts.map((p, i) => mm(call, `ridge.posts[${i}]`, p)), postSize: ridge.postSize ?? null, postBaseZMm: ridge.postBase === undefined ? null : mm(call, "ridge.postBase", ridge.postBase) } : null,
      hipSize: spec.hipSize?.replace(/\s/g, "").toLowerCase() ?? null,
      headerPlies: plies(call, "headerPlies", spec.headerPlies) ?? null,
      trimmerPlies: plies(call, "trimmerPlies", spec.trimmerPlies) ?? null,
      openings: Object.fromEntries(Object.entries(spec.openings ?? {}).map(([k, o]) => [k, { ...(o.headerPlies !== undefined ? { headerPlies: plies(call, `${k} headerPlies`, o.headerPlies) } : {}), ...(o.trimmerPlies !== undefined ? { trimmerPlies: plies(call, `${k} trimmerPlies`, o.trimmerPlies) } : {}) }])),
      ...(spec.blockingAtSupports !== undefined ? { blockingAtSupports: spec.blockingAtSupports } : {}),
      rafters: spec.rafters ?? {},
      trusses: spec.trusses ?? [],
    });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const values = encoded.values;
    const existing = roofSetsByRoof(elements).get(roof.id)?.[0];
    if (existing) {
      if (spec.id !== undefined && spec.id !== existing.id) fail(call, `roof ${roof.id} is already framed by ${existing.id}. Change that set (leave id out), or delete it first.`);
      ctx.edit({ type: "set_element_values", elementIds: [existing.id], values });
      return existing.id;
    }
    const id = spec.id ?? ctx.id("roof-framing");
    const levelId = (roof as { readonly levelId?: unknown }).levelId;
    if (typeof levelId !== "string") return fail(call, `roof ${roof.id} has no level.`);
    const outline = surfaceFaceRow(roof.kind)?.footprint(roof, elements) ?? [];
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
