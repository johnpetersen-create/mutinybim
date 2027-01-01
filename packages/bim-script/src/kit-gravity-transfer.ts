// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import {
  forceSum, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, gravityTransferOf, gravityTransferPlacement, gravityTransferSets, isFloorFraming, isGravityTransfer, isRoofFraming, cfsDeckKind, LOAD_SOURCE_MAX, patternedSupports, readTransferSettings, reviewValues,
  transferSettingValues, type CaseForces, type StatedAddedLoad, type Target, type TransferCase,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.gravityTransfer / gravityTransferOf / reviewGravityTransfer: the
 * gravity load path of a house's wood framing.
 *
 * A gravity transfer set lists the floor and roof framing sets whose loads it
 * carries, and the area loads the engineer states for them, each with its
 * source. On every read the path is worked out from the model: each joist's and
 * rafter's load over its tributary area, its reactions on what it bears on,
 * each girder, header and ridge beam onto its posts or walls, each wall down
 * through the floors to the wall, floor member or footing under it, a wall's
 * load over an opening to the jambs, and the foundation reactions. Missing
 * supports, discontinuous walls and concentrated loads are findings with the
 * framing the path needs proposed, never added. Bearing is geometric until an
 * engineer's current review verifies it; a change to the geometry, loads or
 * supports makes the review stale. A truss carries the reactions its supplier
 * states; wind that lifts keeps its sign. Nothing is sized, no load combination
 * is formed, and no capacity is checked.
 */

export interface StatedLoad {
  /** Pounds per square foot on the horizontal projection, as the engineer states it. */
  readonly psf: number;
  /** Where it comes from: "ASCE 7-22 Table 4.3-1, residential", "dead load takeoff D-1". */
  readonly source: string;
}

export interface AddedLoadSpec {
  readonly id: string;
  /** The wall it sits on, or the framing set, with `point`. */
  readonly on: string;
  readonly case: TransferCase;
  /** Pounds per foot along the wall. Give this or `lb`. */
  readonly plf?: number;
  /** One load, in pounds. */
  readonly lb?: number;
  readonly from?: Measure;
  readonly to?: Measure;
  readonly at?: Measure;
  /** On a dead plf along a cold-formed steel wall that states its own weight: this is something else, such as brick. Without it, the weight may be in twice, which is an error finding. */
  readonly notOwnWeight?: true;
  /** On a floor or roof framing set: where in plan. The member under it takes it, or the two either side share it where there is deck between them. Over an opening nothing carries it, which is an error finding. */
  readonly point?: { readonly x: Measure; readonly y: Measure };
  readonly source: string;
}

export interface GravityTransferSpec {
  /** The floor and roof framing sets whose loads this carries. Each set in one transfer only. */
  readonly framing: readonly string[];
  readonly floorLoads?: { readonly dead?: StatedLoad; readonly live?: StatedLoad };
  readonly roofLoads?: { readonly dead?: StatedLoad; readonly roofLive?: StatedLoad; readonly snow?: StatedLoad; readonly windDown?: StatedLoad; readonly windUp?: StatedLoad };
  /**
   * Loads on walls that no framing set gives: a wall's own weight, a rim, a chimney. A line load runs the wall's length,
   * or from `from` to `to` along it; a point load sits at `at`. Listing them replaces those it had.
   */
  readonly addedLoads?: readonly AddedLoadSpec[];
  /** Change this transfer set; leave out to create one. A new one is placed on the lowest level its framing bears on. */
  readonly id?: string;
}

export interface TransferForces {
  readonly dead: Measure;
  readonly floorLive: Measure;
  readonly roofLive: Measure;
  readonly snow: Measure;
  readonly windDown: Measure;
  /** Wind that lifts: negative. */
  readonly windUp: Measure;
}

export interface GravityTransferInfo {
  readonly id: string;
  readonly complete: boolean;
  readonly review: { readonly state: "none" | "current" | "stale"; readonly changed: readonly string[]; readonly by: string | null; readonly date: string | null; readonly source: string | null };
  readonly loads: readonly { readonly id: string; readonly psf: number; readonly source: string }[];
  readonly framing: readonly { readonly id: string; readonly kind: "floor" | "roof"; readonly members: number; readonly carried: boolean }[];
  readonly members: readonly { readonly id: string; readonly label: string; readonly role: string; readonly span: Measure; readonly on: readonly [string, string]; readonly reactions: readonly [TransferForces, TransferForces]; /** A continuous member's supports between its ends. */ readonly between: readonly { readonly on: string; readonly at: Measure; readonly reaction: TransferForces }[]; readonly pointLoads: number }[];
  readonly walls: readonly { readonly id: string; readonly carries: TransferForces; readonly pointLoads: number; readonly headers: readonly { readonly openingId: string; readonly span: Measure; readonly jambs: readonly [TransferForces, TransferForces] }[]; readonly packs: readonly { readonly id: string; readonly label: string; readonly carries: TransferForces; readonly from: readonly string[]; readonly offset: Measure }[] }[];
  /** Trusses, with the reactions their supplier states. */
  readonly trusses: readonly { readonly part: string; readonly mark: string; readonly bearings: readonly { readonly id: string; readonly on: string; readonly reaction: TransferForces }[] }[];
  readonly posts: readonly { readonly id: string; readonly label: string; readonly carries: TransferForces }[];
  /** Each support that carries more with live load left off another span of a continuous or cantilevered member. Designs use this load. Empty where there are none. */
  readonly patterned: readonly { readonly kind: "wall" | "post" | "header" | "pack" | "foundation" | "handoff"; readonly id: string; readonly label: string; readonly heaviest: TransferForces }[];
  readonly foundations: readonly { readonly id: string; readonly reaction: TransferForces; readonly from: readonly string[] }[];
  readonly handedOff: readonly { readonly id: string; readonly load: TransferForces; readonly from: readonly string[] }[];
  readonly missing: readonly { readonly from: string; readonly why: string; readonly load: TransferForces }[];
  readonly bearings: readonly { readonly from: string; readonly to: string; readonly via: string; readonly basis: "geometric" | "verified"; readonly load: TransferForces }[];
  readonly equilibrium: { readonly applied: TransferForces; readonly atFoundations: TransferForces; readonly handedOff: TransferForces; readonly missing: TransferForces; readonly residual: TransferForces };
  readonly proposals: readonly { readonly kind: string; readonly in: string; readonly reason: string; readonly load: TransferForces }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC_OPTIONS = knownOptionKeys<GravityTransferSpec>({ framing: true, floorLoads: true, roofLoads: true, addedLoads: true, id: true });
const FLOOR_OPTIONS = knownOptionKeys<NonNullable<GravityTransferSpec["floorLoads"]>>({ dead: true, live: true });
const ROOF_OPTIONS = knownOptionKeys<NonNullable<GravityTransferSpec["roofLoads"]>>({ dead: true, roofLive: true, snow: true, windDown: true, windUp: true });
const ADDED_OPTIONS = knownOptionKeys<AddedLoadSpec>({ id: true, on: true, case: true, plf: true, lb: true, from: true, to: true, at: true, point: true, notOwnWeight: true, source: true });
const LOAD_OPTIONS = knownOptionKeys<StatedLoad>({ psf: true, source: true });

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const force = (n: number): Measure => measure("force", Math.round(n * 10) / 10, "N");
const forces = (f: CaseForces): TransferForces => ({ dead: force(f.dead), floorLive: force(f.floor_live), roofLive: force(f.roof_live), snow: force(f.snow), windDown: force(f.wind_down), windUp: force(f.wind_up) });
const targetName = (t: Target) => (t.kind === "missing" ? "nothing" : t.id);

function stated(call: string, what: string, l: StatedLoad | undefined): StatedLoad | undefined {
  if (l === undefined) return undefined;
  assertKnownOptions(l, LOAD_OPTIONS, `${call} ${what}`);
  if (typeof l.psf !== "number" || !Number.isFinite(l.psf) || l.psf < 0 || l.psf > 1000) fail(call, `${what}.psf is a number of psf from 0 to 1000.`);
  if (typeof l.source !== "string" || l.source.trim().length < 3) fail(call, `${what}.source says where the load comes from (a code table, a takeoff): at least 3 characters.`);
  if (l.source.length > LOAD_SOURCE_MAX) fail(call, `${what}.source is at most ${LOAD_SOURCE_MAX} characters.`);
  return { psf: l.psf, source: l.source.trim() };
}

function addedLoad(call: string, i: number, l: AddedLoadSpec, elements: Readonly<Record<string, BimElement>>): StatedAddedLoad {
  const what = `addedLoads[${i}]`;
  assertKnownOptions(l, ADDED_OPTIONS, `${call} ${what}`);
  if (l.point) {
    if (elements[l.on]?.kind !== "component") fail(call, `${what}.on is ${l.on}, which is not a framing set in the model.`);
    if (l.lb === undefined || l.plf !== undefined || l.at || l.from || l.to) fail(call, `${what} is on framing at a point: give it lb, and no plf, at, from or to.`);
    const plan = (m: Measure) => (m?.kind === "length" ? Math.round(measureIn(m, "mm") * 10) / 10 : fail(call, `${what}.point is two lengths, x and y.`));
    return { id: l.id, on: l.on, case: l.case, lb: l.lb as number, x_mm: plan(l.point.x), y_mm: plan(l.point.y), source: l.source };
  }
  if (elements[l.on]?.kind !== "wall") fail(call, `${what}.on is ${l.on}, which is not a wall in the model.`);
  const mm = (k: "from" | "to" | "at") => {
    const m = l[k];
    if (m === undefined) return {};
    if (m.kind !== "length") fail(call, `${what}.${k} is a length along the wall, such as units.ft(6).`);
    return { [`${k}_mm`]: Math.round(measureIn(m, "mm") * 10) / 10 };
  };
  if ((l.plf === undefined) === (l.lb === undefined)) fail(call, `${what} is a line load (plf) or a point load (lb), one of them.`);
  return { id: l.id, on: l.on, case: l.case, ...(l.plf !== undefined ? { plf: l.plf } : {}), ...(l.lb !== undefined ? { lb: l.lb } : {}), ...mm("from"), ...mm("to"), ...mm("at"), ...(l.notOwnWeight ? { not_own_weight: true as const } : {}), source: l.source };
}

function transferElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  if (el && isGravityTransfer(el)) return el;
  return fail(call, `there is no gravity transfer set ${id}. Read components in the script's reads.`);
}

function info(call: string, elements: Readonly<Record<string, BimElement>>, el: BimElement, units: UnitSystem | undefined): GravityTransferInfo {
  const read = gravityTransferOf(elements, el, units) ?? fail(call, `${el.id} is not a gravity transfer set.`);
  const r = read.result;
  return {
    id: el.id, complete: read.complete, review: read.review,
    loads: read.loads.map((l) => ({ id: l.id, psf: l.psf, source: l.source })),
    framing: read.framing.map((f) => ({ id: f.id, kind: f.kind, members: f.members, carried: f.carried })),
    members: r.spans.filter((s) => forceSum(s.applied) > 0 || s.pointLoads.length > 0).map((s) => ({
      id: s.id, label: s.label, role: s.role, span: measure("length", Math.round(s.spanMm), "mm"), on: [targetName(s.supports[0]), targetName(s.supports[1])] as const,
      reactions: [forces(s.reactionA), forces(s.reactionB)] as const,
      between: s.between.map((b) => ({ on: targetName(b.target), at: measure("length", Math.round(b.station), "mm"), reaction: forces(b.reaction) })), pointLoads: s.pointLoads.length,
    })),
    walls: r.walls.filter((w) => forceSum(w.received) > 0).map((w) => ({
      id: w.id, carries: forces(w.received), pointLoads: w.pointLoads.length,
      headers: w.headers.map((h) => ({ openingId: h.openingId, span: measure("length", Math.round(h.spanMm), "mm"), jambs: [forces(h.reactions[0]), forces(h.reactions[1])] as const })),
      packs: w.packs.map((k) => ({ id: k.packId, label: k.label, carries: forces(k.load), from: k.from, offset: measure("length", Math.round(k.offsetMm), "mm") })),
    })),
    trusses: r.trusses.map((t) => ({ part: t.id, mark: t.label, bearings: t.bearings.map((b) => ({ id: b.id, on: targetName(b.target), reaction: forces(b.load) })) })),
    posts: r.posts.map((p) => ({ id: p.id, label: p.label, carries: forces(p.load) })),
    patterned: patternedSupports(r, read.heaviest).map((p) => ({ kind: p.kind, id: p.id, label: p.label, heaviest: forces(p.heaviest) })),
    foundations: r.foundations.map((f) => ({ id: f.id, reaction: forces(f.load), from: f.from })),
    handedOff: r.handoffs.map((h) => ({ id: h.id, load: forces(h.load), from: h.from })),
    missing: r.missing.map((m) => ({ from: m.from, why: m.why, load: forces(m.load) })),
    bearings: read.edges.map((e) => ({ from: e.from, to: e.to, via: e.via, basis: e.basis, load: forces(e.load) })),
    equilibrium: { applied: forces(r.equilibrium.applied), atFoundations: forces(r.equilibrium.atFoundations), handedOff: forces(r.equilibrium.handedOff), missing: forces(r.equilibrium.missing), residual: forces(r.equilibrium.residual) },
    proposals: r.proposals.map((p) => ({ kind: p.kind, in: p.in, reason: p.reason, load: forces(p.load) })),
    findings: read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}

export const gravityTransfer = {
  /**
   * Carry the gravity loads of floor and roof framing down to the foundations. List the framing sets and state
   * each area load with its source; loads left out are carried as nothing and reported. Calling it with the id of a
   * set rewrites that set's framing and loads in place, which makes its review stale. Returns its id.
   */
  gravityTransfer(ctx: ScriptContext, spec: GravityTransferSpec): string {
    const call = "structural.gravityTransfer";
    assertKnownOptions(spec, SPEC_OPTIONS, call);
    const elements = elementsOf(ctx);
    if (!Array.isArray(spec.framing) || !spec.framing.length || spec.framing.some((s) => typeof s !== "string")) fail(call, "framing is a list of floor and roof framing set ids.");
    for (const f of spec.framing) {
      const set = elements[f];
      if (!set || !(isFloorFraming(set) || isRoofFraming(set) || cfsDeckKind(set))) fail(call, `${f} is not a floor or roof framing set. Frame it with structural.frameFloor or structural.frameRoof, or in cold-formed steel with structural.steelFloor or structural.steelRoof, and read components.`);
    }
    if (new Set(spec.framing).size !== spec.framing.length) fail(call, "framing lists a set twice: its loads would be counted twice.");
    if (spec.floorLoads) assertKnownOptions(spec.floorLoads, FLOOR_OPTIONS, `${call} floorLoads`);
    if (spec.roofLoads) assertKnownOptions(spec.roofLoads, ROOF_OPTIONS, `${call} roofLoads`);
    for (const other of gravityTransferSets(elements)) {
      if (other.id === spec.id) continue;
      const dup = readTransferSettings(other).settings.framing.find((f) => spec.framing.includes(f));
      if (dup) fail(call, `${dup} is already carried by gravity transfer ${other.id}: its loads would be counted twice. Change that set, or take ${dup} out of it.`);
    }
    const floor = { dead: stated(call, "floorLoads.dead", spec.floorLoads?.dead), floor_live: stated(call, "floorLoads.live", spec.floorLoads?.live) };
    const roof = { dead: stated(call, "roofLoads.dead", spec.roofLoads?.dead), roof_live: stated(call, "roofLoads.roofLive", spec.roofLoads?.roofLive), snow: stated(call, "roofLoads.snow", spec.roofLoads?.snow), wind_down: stated(call, "roofLoads.windDown", spec.roofLoads?.windDown), wind_up: stated(call, "roofLoads.windUp", spec.roofLoads?.windUp) };
    const added = spec.addedLoads?.map((l, i) => addedLoad(call, i, l, elements));
    const drop = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    const encoded = transferSettingValues({ framing: spec.framing, floorLoads: drop(floor), roofLoads: drop(roof), ...(added ? { added } : {}) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (spec.id !== undefined) {
      const had = elements[spec.id];
      if (had) {
        if (!isGravityTransfer(had)) fail(call, `${spec.id} is a ${had.kind}, not a gravity transfer set.`);
        ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
        return had.id;
      }
    }
    const place = gravityTransferPlacement(elements, spec.framing);
    if (!place) return fail(call, "no listed framing set is on a level.");
    const id = spec.id ?? ctx.id("gravity-transfer");
    ctx.edit({
      type: "create_element", elementId: id, levelId: place.levelId, kind: "component", category: GRAVITY_TRANSFER_CATEGORY, classId: GRAVITY_TRANSFER_CLASS,
      placement: { kind: "point", position: place.at, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** Read a gravity transfer set: member reactions, wall, header and post loads, foundation reactions, what reaches nothing, equilibrium, findings and proposals. Forces in newtons by case. */
  gravityTransferOf(ctx: ScriptContext, id: string): GravityTransferInfo {
    const call = "structural.gravityTransferOf";
    return info(call, elementsOf(ctx), transferElement(ctx, call, id), unitsOf(ctx));
  },

  /** Every gravity transfer set in the model. */
  gravityTransfers(ctx: ScriptContext): GravityTransferInfo[] {
    const elements = elementsOf(ctx);
    return gravityTransferSets(elements).map((el) => info("structural.gravityTransfers", elements, el, unitsOf(ctx)));
  },

  /**
   * Record an engineer's review of the path as the model is now: who, when, and what they reviewed it against. The
   * bearings they verified (element ids of supports on the path, or ["*"] for all) read as verified until the
   * geometry, loads or supports change; then the review is stale. The engineer's own act: a script only records it.
   */
  reviewGravityTransfer(ctx: ScriptContext, id: string, review: { readonly by: string; readonly date: string; readonly source: string; readonly verified: readonly string[] }): void {
    const call = "structural.reviewGravityTransfer";
    assertKnownOptions(review, knownOptionKeys<typeof review>({ by: true, date: true, source: true, verified: true }), call);
    const el = transferElement(ctx, call, id);
    const elements = elementsOf(ctx);
    const read = gravityTransferOf(elements, el, unitsOf(ctx)) ?? fail(call, `${id} is not a gravity transfer set.`);
    if (typeof review.by !== "string" || review.by.trim().length < 2) fail(call, "by names the reviewing engineer.");
    if (typeof review.date !== "string" || review.date.trim().length < 4) fail(call, "date is the review's date (2026-12-23).");
    if (typeof review.source !== "string" || review.source.trim().length < 3) fail(call, "source says what was reviewed (calculation package, drawing set).");
    if (!Array.isArray(review.verified)) fail(call, "verified is a list of support ids on the path, or [\"*\"].");
    const on = new Set(read.edges.map((e) => e.to));
    for (const v of review.verified) if (v !== "*" && !on.has(v)) fail(call, `${v} is not a support on this path: verify only bearings the path uses.`);
    if (read.result.missing.length && review.verified.includes("*")) fail(call, "the path has loads reaching no support: verify named bearings only, not [\"*\"], until every load reaches a support.");
    const encoded = reviewValues({ by: review.by.trim(), date: review.date.trim(), source: review.source.trim(), ...read.signatures }, review.verified);
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
  },
};
