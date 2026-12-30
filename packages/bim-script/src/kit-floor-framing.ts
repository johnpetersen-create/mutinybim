// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { otherHostMaterial,
  designFloorMember, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, FLOOR_GEOMETRY_KEYS, floorCutList, floorFramingOf, floorMemberGeometryOf, floorMemberPasses, floorSchedule, floorSetsByFloor,
  floorSettingValues, isFloorFraming, isRefused, memberStock, ndsBasisOf, ndsCodeOfRecord, planFloorFramingSave, planFloorFramingUnsave, readFloorSettings, sawnStock, savedFloorPartIds,
  type FloorGirderSetting, type FloorMemberEnd, type FloorRole,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.frameFloor / floorFraming / saveFloorFraming / unsaveFloorFraming / designFloorMember:
 * wood floor framing.
 *
 * A floor framing set names its floor (a slab: the subfloor deck) and stores only what the engineer
 * states: joist stock, spacing and direction, the walls and beams the joists or girder ends bear on, girders and their
 * posts, header and trimmer plies, blocking rows, and overrides. Joists, rims, bands, headers,
 * trimmers, tail joists, girders and posts are worked out from the floor on every read, and the
 * floor's holes (drawn, or cut by what it hosts) are its openings. An edge at an angle to the joists
 * gets a rim along it and joists cut to it; joists cantilever only where their backspan is stated. Nothing is sized here. designFloorMember checks one member with
 * struct.wood_floor_member under the project's NDS Code of Record (2018 or 2024), from loads and design
 * values the engineer states.
 */

export interface FloorGirderSpec {
  /** A short id: G1. */
  readonly id: string;
  /** A point the girder passes through; it runs across the joists. */
  readonly through: { readonly x: Measure; readonly y: Measure };
  /** Built-up sawn size: "3-2x10". */
  readonly size: string;
  /** Post centres along the girder from its start: its right-hand end, looking the way the joists run (its east end where they run at 90). */
  readonly posts?: readonly Measure[];
  readonly postSize?: string;
  /** How far below the top of the joists the posts stand (positive). */
  readonly postBaseBelowJoists?: Measure;
}

export interface FloorCantileverSpec {
  /** The wall, beam or girder the joists run over to a free end. */
  readonly over: string;
  /** The least distance each joist runs back from it, uncut, to the support that carries its other end. */
  readonly backspan: Measure;
}

export interface FrameFloorSpec {
  /** The floor (slab) to frame. */
  readonly floor: string;
  /** Sawn joist size ("2x10"), or leave out and give joistProduct. */
  readonly joistSize?: string;
  /** An engineered joist as its maker describes it: drawn to its stated size, never designed here. */
  readonly joistProduct?: { readonly kind: "i_joist" | "lvl" | "lsl" | "psl" | "glulam"; readonly label: string; readonly manufacturer: string; readonly series?: string; readonly width: Measure; readonly depth: Measure };
  /** Rim and band size. Default: the joist stock. */
  readonly rimSize?: string;
  readonly spacing: Measure;
  /** The direction the joists run, degrees counter-clockwise from the model's x axis. */
  readonly direction: number;
  readonly layoutFrom?: "min" | "max";
  /** The walls and beams under joists or girder ends, including flat wall pockets. Never inferred. */
  readonly supports: readonly string[];
  readonly girders?: readonly FloorGirderSpec[];
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  /** Per-hole changes: { hole1: { headerPlies: 3 } }. With follow, headers run along an opening's own angled edges, inside the square frame round it. */
  readonly openings?: Readonly<Record<string, { readonly headerPlies?: number; readonly trimmerPlies?: number; readonly follow?: boolean }>>;
  /** How the rim along a curved edge is made: "segments" is straight pieces as drawn, mitred. Without it a curved floor is refused. */
  readonly curvedRim?: "segments";
  readonly blockingAtSupports?: boolean;
  /** Distances along the joists from the floor's start edge. */
  readonly blockingRows?: readonly Measure[];
  readonly bridgingRows?: readonly Measure[];
  /** Supports the joists cantilever over. Blocking is framed over each. Without one, an end over no support is refused. */
  readonly cantilevers?: readonly FloorCantileverSpec[];
  /** Per-joist changes by layout number: { 5: { double: true } }. */
  readonly joists?: Readonly<Record<string, { readonly double?: boolean; readonly skip?: boolean }>>;
  readonly id?: string;
}

export interface FloorMemberInfo {
  readonly id: string;
  readonly key: string;
  readonly role: FloorRole;
  readonly size: string;
  /** A built-up member's whole ("2-2x10") and which ply of it this is. Designing any ply designs the whole. */
  readonly assembly?: string;
  readonly ply?: number;
  readonly length: Measure;
  readonly openingId?: string;
  readonly girderId?: string;
  /** What each end bears on (a support id, a girder, post, or H-hole1 for a header). */
  readonly bearsOn?: readonly [string, string];
  /** How each end is carried: a seat the framing gives a length for, a support with no length given ("unstated"), a hanger ("hung"), or nothing ("none"). */
  readonly ends?: readonly [FloorMemberEnd, FloorMemberEnd];
  /** Between bearing centres. */
  readonly span?: Measure;
  /** How far each end runs past the bearing centre of its last support, for a cantilevered joist. */
  readonly overhang?: readonly [Measure, Measure];
  /** Supports an uncut joist runs over between the two it bears on. */
  readonly runsOver?: readonly string[];
}

export interface FloorFramingInfo {
  readonly id: string;
  readonly floor: string | null;
  readonly complete: boolean;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly duplicateOf: string | null;
  readonly members: readonly FloorMemberInfo[];
  /** By role and size: count and total length. */
  readonly schedule: readonly { readonly role: FloorRole; readonly size: string; readonly count: number; readonly totalLength: Measure }[];
  readonly cutList: readonly { readonly size: string; readonly role: FloorRole; readonly length: Measure; readonly count: number }[];
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly openingId?: string }[];
}

export type FloorMemberDesignSpec = {
  /** The floor framing set's id, or its floor's. */
  readonly framing: string;
  /** The member's key, from structural.floorFraming: "J4:G1>H-hole1". */
  readonly member: string;
} & Readonly<Record<string, unknown>>;

export interface FloorMemberDesignInfo {
  readonly framing: string;
  readonly memberKey: string;
  readonly status: "passes" | "fails" | "incomplete";
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  readonly missing: readonly string[];
  /** The calc's values, by key (bending, shear, bearing and deflection ratios). */
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
  readonly input: Readonly<Record<string, unknown>>;
}

const FRAME_OPTIONS = knownOptionKeys<FrameFloorSpec>({
  floor: true, joistSize: true, joistProduct: true, rimSize: true, spacing: true, direction: true, layoutFrom: true, supports: true, girders: true, headerPlies: true, trimmerPlies: true,
  openings: true, blockingAtSupports: true, blockingRows: true, bridgingRows: true, cantilevers: true, curvedRim: true, joists: true, id: true,
});
const GIRDER_OPTIONS = knownOptionKeys<FloorGirderSpec>({ id: true, through: true, size: true, posts: true, postSize: true, postBaseBelowJoists: true });

const CANTILEVER_OPTIONS = knownOptionKeys<FloorCantileverSpec>({ over: true, backspan: true });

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

/** The floor framing set given its id or its floor's. */
export function floorFramingElement(ctx: ScriptContext, call: string, idOrFloor: string): BimElement {
  const elements = elementsOf(ctx);
  const el = elements[idOrFloor];
  if (el && isFloorFraming(el)) return el;
  if (el?.kind === "slab") {
    const set = floorSetsByFloor(elements).get(el.id)?.[0];
    if (set) return set;
    return fail(call, `floor ${el.id} has no framing. Frame it with structural.frameFloor first.`);
  }
  return fail(call, `there is no floor framing set or floor ${idOrFloor}. Read components and slabs in the script's reads.`);
}

function info(call: string, elements: Readonly<Record<string, BimElement>>, el: BimElement, units: UnitSystem | undefined): FloorFramingInfo {
  const read = floorFramingOf(elements, el, units) ?? fail(call, `${el.id} is not a floor framing set.`);
  return {
    id: el.id, floor: read.floorId, complete: read.complete, saved: read.saved, stale: read.stale, duplicateOf: read.duplicateOf,
    members: read.members.map((m) => ({
      id: m.id, key: m.key, role: m.role, size: m.size, length: len(m.lengthMm),
      ...(m.assembly ? { assembly: m.assembly } : {}), ...(m.ply ? { ply: m.ply } : {}), ...(m.ends ? { ends: m.ends } : {}), ...(m.openingId ? { openingId: m.openingId } : {}), ...(m.girderId ? { girderId: m.girderId } : {}),
      ...(m.bearsOn ? { bearsOn: m.bearsOn } : {}), ...(m.spanMm !== undefined ? { span: len(m.spanMm) } : {}),
      ...(m.overhangMm ? { overhang: [len(m.overhangMm[0]), len(m.overhangMm[1])] as const } : {}), ...(m.between ? { runsOver: m.between.map((b) => b.on) } : {}),
    })),
    schedule: floorSchedule(read.members).map((r) => ({ role: r.role, size: r.size, count: r.count, totalLength: len(r.totalLengthMm) })),
    cutList: floorCutList(read.members).map((r) => ({ size: r.size, role: r.role, length: len(r.lengthMm), count: r.count })),
    openings: read.openings,
    findings: read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ...(f.openingId ? { openingId: f.openingId } : {}) })),
  };
}

export const floorFraming = {
  /**
   * Frame a floor, or change its framing: one framing set per floor. State the joist stock, spacing and direction,
   * and the walls or beams it bears on; girders, plies at openings, blocking, cantilevers and overrides as the engineer specifies.
   * Calling it again for a framed floor rewrites that set's settings in place (its id stays). Returns its id.
   */
  frameFloor(ctx: ScriptContext, spec: FrameFloorSpec): string {
    const call = "structural.frameFloor";
    assertKnownOptions(spec, FRAME_OPTIONS, call);
    const elements = elementsOf(ctx);
    const slab = elements[spec.floor];
    if (slab?.kind !== "slab") return fail(call, `there is no floor (slab) ${spec.floor}. Read slabs in the script's reads.`);
    const other = otherHostMaterial(elements, slab.id, "wood");
    if (other) fail(call, `${other.words}.`);
    if ((spec.joistSize === undefined) === (spec.joistProduct === undefined)) fail(call, "give joistSize (sawn, 2x10) or joistProduct (an engineered joist), one of them.");
    if (spec.joistSize !== undefined && !memberStock(spec.joistSize)) fail(call, `joist size "${spec.joistSize}" is not a sawn size (2x6 to 2x12) or steel C-section (1000S162-54) this framing reads.`);
    if (spec.rimSize !== undefined && !memberStock(spec.rimSize, ["stud", "track"])) fail(call, `rim size "${spec.rimSize}" is not a sawn size or steel section this framing reads.`);
    if (typeof spec.direction !== "number" || !Number.isFinite(spec.direction)) fail(call, "direction is the joists' direction in degrees (0 runs them along x).");
    if (!Array.isArray(spec.supports) || spec.supports.some((s) => typeof s !== "string")) fail(call, "supports is a list of wall or beam ids.");
    for (const s of spec.supports) if (!elements[s]) fail(call, `support ${s} is not in the model. Read walls and beams in the script's reads.`);
    const girders: FloorGirderSetting[] = (spec.girders ?? []).map((g) => {
      assertKnownOptions(g, GIRDER_OPTIONS, `${call} girders`);
      if (!sawnStock(g.size)) fail(call, `girder ${g.id}: "${g.size}" is not a built-up sawn size this framing reads (3-2x10).`);
      if (g.postSize !== undefined && !sawnStock(g.postSize)) fail(call, `girder ${g.id}: post size "${g.postSize}" is not a sawn size (4x4, 6x6).`);
      return {
        id: g.id, x: mm(call, `girder ${g.id} through.x`, g.through?.x), y: mm(call, `girder ${g.id} through.y`, g.through?.y), size: g.size,
        postsMm: (g.posts ?? []).map((p, i) => mm(call, `girder ${g.id} posts[${i}]`, p)),
        postSize: g.postSize ?? null,
        postBaseMm: g.postBaseBelowJoists === undefined ? null : -Math.abs(mm(call, `girder ${g.id} postBaseBelowJoists`, g.postBaseBelowJoists)),
      };
    });
    const cantilevers: Record<string, number> = {};
    for (const c of spec.cantilevers ?? []) {
      assertKnownOptions(c, CANTILEVER_OPTIONS, `${call} cantilevers`);
      if (!spec.supports.includes(c.over) && !girders.some((g) => g.id === c.over)) fail(call, `cantilevers: ${c.over} is not one of this floor's supports or girders.`);
      if (cantilevers[c.over] !== undefined) fail(call, `cantilevers: ${c.over} is given twice.`);
      const back = mm(call, `cantilevers ${c.over} backspan`, c.backspan);
      if (!(back > 0)) fail(call, `cantilevers: the backspan behind ${c.over} must be over zero.`);
      cantilevers[c.over] = back;
    }
    const p = spec.joistProduct;
    const encoded = floorSettingValues({
      floorId: slab.id,
      joistSize: spec.joistSize?.replace(/\s/g, "").toLowerCase() ?? null,
      joistProduct: p ? { kind: p.kind, label: p.label, manufacturer: p.manufacturer, ...(p.series ? { series: p.series } : {}), widthMm: mm(call, "joistProduct.width", p.width), depthMm: mm(call, "joistProduct.depth", p.depth) } : null,
      rimSize: spec.rimSize?.replace(/\s/g, "").toLowerCase() ?? null,
      spacingMm: r3(mm(call, "spacing", spec.spacing)),
      directionDeg: spec.direction,
      ...(spec.layoutFrom ? { layoutFrom: spec.layoutFrom } : {}),
      supports: spec.supports,
      girders,
      headerPlies: plies(call, "headerPlies", spec.headerPlies) ?? null,
      trimmerPlies: plies(call, "trimmerPlies", spec.trimmerPlies) ?? null,
      openings: Object.fromEntries(Object.entries(spec.openings ?? {}).map(([k, o]) => [k, { ...(o.headerPlies !== undefined ? { headerPlies: plies(call, `${k} headerPlies`, o.headerPlies) } : {}), ...(o.trimmerPlies !== undefined ? { trimmerPlies: plies(call, `${k} trimmerPlies`, o.trimmerPlies) } : {}), ...(o.follow ? { follow: true } : {}) }])),
      ...(spec.blockingAtSupports !== undefined ? { blockingAtSupports: spec.blockingAtSupports } : {}),
      blockingRows: (spec.blockingRows ?? []).map((m, i) => mm(call, `blockingRows[${i}]`, m)),
      bridgingRows: (spec.bridgingRows ?? []).map((m, i) => mm(call, `bridgingRows[${i}]`, m)),
      joists: spec.joists ?? {},
      cantilevers,
      curvedRim: spec.curvedRim === "segments",
    });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const values = encoded.values;
    const existing = floorSetsByFloor(elements).get(slab.id)?.[0];
    if (existing) {
      if (spec.id !== undefined && spec.id !== existing.id) fail(call, `floor ${slab.id} is already framed by ${existing.id}. Change that set (leave id out), or delete it first.`);
      ctx.edit({ type: "set_element_values", elementIds: [existing.id], values });
      return existing.id;
    }
    const id = spec.id ?? ctx.id("floor-framing");
    const levelId = slab.placement?.kind === "area" ? slab.placement.levelId : (slab as { readonly levelId?: string }).levelId;
    if (!levelId) return fail(call, `floor ${slab.id} has no level.`);
    const xs = slab.outline.map((q) => q.x);
    const ys = slab.outline.map((q) => q.y);
    ctx.edit({
      type: "create_element", elementId: id, levelId, kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS,
      placement: { kind: "point", position: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, rotationDeg: spec.direction },
      size: { widthMm: Math.max(1, Math.round(Math.max(...xs) - Math.min(...xs))), depthMm: Math.max(1, Math.round(Math.max(...ys) - Math.min(...ys))) },
      values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** A floor's framing as it is now: members with stable ids, the schedule, the cut list, its openings and findings. Give the set's id or the floor's. */
  floorFraming(ctx: ScriptContext, idOrFloor: string): FloorFramingInfo {
    const el = floorFramingElement(ctx, "structural.floorFraming", idOrFloor);
    return info("structural.floorFraming", elementsOf(ctx), el, unitsOf(ctx));
  },

  /**
   * Save the framing as parts, one per member with its stable id. Refused in words for incomplete framing (a missing
   * support, an opening or girder it could not frame) and for a duplicate set. Saving again replaces only this set's
   * own parts; an unchanged floor saved twice gives the same parts.
   */
  saveFloorFraming(ctx: ScriptContext, idOrFloor: string): { readonly parts: readonly string[]; readonly replaced: number } {
    const call = "structural.saveFloorFraming";
    const el = floorFramingElement(ctx, call, idOrFloor);
    const levelId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : null;
    if (!levelId) return fail(call, `${el.id} has no level.`);
    const plan = planFloorFramingSave(elementsOf(ctx), el, levelId);
    if (!plan.ok) return fail(call, plan.reason);
    for (const c of plan.commands) ctx.edit(c);
    return { parts: plan.placed, replaced: plan.replaced.length };
  },

  /** Turn saved floor framing back into derived framing: delete only this set's saved parts and clear its saved record. */
  unsaveFloorFraming(ctx: ScriptContext, idOrFloor: string): { readonly deleted: number } {
    const el = floorFramingElement(ctx, "structural.unsaveFloorFraming", idOrFloor);
    const elements = elementsOf(ctx);
    const deleted = savedFloorPartIds(elements, el.id).length;
    if (!readFloorSettings(el).saved && deleted === 0) return { deleted: 0 };
    for (const c of planFloorFramingUnsave(elements, el)) ctx.edit(c);
    return { deleted };
  },

  /**
   * Check one floor member (joist, tail joist, trimmer, header or girder piece) with struct.wood_floor_member: the
   * span, plies, size and bearing come from the framing; give the loads in plf with load_source, the design values
   * with design_value_source, size_factor, repetitive_member, compression_edge and the deflection limits. A built-up
   * member is designed whole from any of its plies, so its loads are the whole member's. Where the framing gives an end no
   * bearing length (hung in a hanger, or a girder on a wall or beam), state bearing_length_in: the shorter of it and the
   * framing's own seat governs. A member with an end on nothing, or a cantilevered one, is refused. The NDS edition is the project's confirmed
   * Code of Record (2018 or 2024). Changes nothing in the model.
   */
  designFloorMember(ctx: ScriptContext, spec: FloorMemberDesignSpec): FloorMemberDesignInfo {
    const call = "structural.designFloorMember";
    if (typeof spec.member !== "string") return fail(call, "name the member to design (its key from structural.floorFraming).");
    const framing = floorFramingElement(ctx, call, spec.framing);
    const elements = elementsOf(ctx);
    const { framing: _f, member: _m, ...mine } = spec;
    const g = floorMemberGeometryOf(elements, framing, spec.member, mine.bearing_length_in);
    if (isRefused(g)) return fail(call, g.refused);
    const given = FLOOR_GEOMETRY_KEYS.filter((k) => mine[k] !== undefined && (k !== "bearing_length_in" || !("stated_bearing_at" in g.geometry)));
    if (given.length) fail(call, `leave out ${given.join(", ")}: the framing gives ${given.length > 1 ? "them" : "it"}.`);
    if (mine.nds !== undefined) fail(call, "leave out nds: the project's confirmed NDS Code of Record gives the edition and its source.");
    if (mine.member_key !== undefined || mine.role !== undefined) fail(call, "leave out member_key and role: the framing gives them.");
    const code = ndsCodeOfRecord(elements);
    const input: Record<string, unknown> = { ...mine, ...g.geometry, ...(code.ok ? { nds: { ...ndsBasisOf(code.record) } } : {}) };
    const empty = { framing: framing.id, memberKey: spec.member, governing: null, maxUtilisation: null, values: {}, input };
    if (!code.ok) return { ...empty, status: "incomplete", missing: [`nds: ${code.reason}`, ...(g.bearingNeeded ? [g.bearingNeeded] : [])] };
    if (g.bearingNeeded) return { ...empty, status: "incomplete", missing: [g.bearingNeeded] };
    const d = designFloorMember(input);
    if (!d.ok) return { ...empty, status: "incomplete", missing: d.missing };
    const values: Record<string, string | number | boolean | null> = {};
    for (const x of d.output.values) values[x.key] = typeof x.value === "object" ? JSON.stringify(x.value) : x.value;
    const util = typeof values.max_utilisation === "number" ? values.max_utilisation : null;
    return { ...empty, status: floorMemberPasses(d) ? "passes" : "fails", governing: typeof values.governing === "string" ? values.governing : null, maxUtilisation: util === null ? null : r3(util), missing: [], values };
  },
};
