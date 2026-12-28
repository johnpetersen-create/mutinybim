// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  isGravityTransfer, isRoofUplift, ROOF_UPLIFT_CATEGORY, ROOF_UPLIFT_CLASS, roofUpliftSets, roofUpliftValues, upliftLoadPathOf,
  type RoofUpliftInput, type UpliftForce, type UpliftItem, type UpliftJoint,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.roofUplift / roofUpliftOf / roofUplifts: roof uplift down the
 * load path.
 *
 * The engineer states the wind uplift on each framed roof, or the site and a
 * pressure coefficient from its figure, and the dead load they allow against
 * it; a truss roof brings its supplier's uplift. The net force at each roof
 * connection, stud line and post is read on the gravity transfer's own path,
 * and a connector set that names this one is checked for it. Paired with a
 * lateral system, the uplift is added to its overturning at each chord. The
 * members it bends the wrong way and the footings are checked where stated,
 * and loadPath lists every link from the roof to the ground.
 */

export type RoofUpliftSpec = RoofUpliftInput & {
  /** The level whose plan draws it. Left out: the gravity transfer's own. */
  readonly level?: string;
  /** Rewrite this set; leave out to create one. */
  readonly id?: string;
};
/** Pounds. wind is as stated, before any factor; net is combined, and up is positive. */
export interface UpliftForceInfo { readonly case: string; readonly windLb: number; readonly trussNetLb: number; readonly deadLb: number; readonly netLb: number }
export interface UpliftJointInfo {
  readonly id: string; readonly kind: UpliftJoint["kind"]; readonly in: string; readonly label: string; readonly jamb: boolean; readonly to: string;
  readonly worst: UpliftForceInfo; readonly forces: readonly UpliftForceInfo[];
}
/** One check and where it is worst. ratio is demand over capacity; null, with `missing`, when it could not be made. */
export interface UpliftCheckInfo { readonly check: string; readonly on: string; readonly case: string; readonly demand: number; readonly capacity: number | null; readonly unit: string; readonly ratio: number | null; readonly status: "ok" | "over" | "unresolved"; readonly basis: string; readonly missing?: string }
export interface RoofUpliftInfo {
  readonly id: string;
  /** Every stated uplift is carried to a foundation or a member handed to another analysis. It is not a check of any connection. */
  readonly complete: boolean;
  readonly basis: "asd" | "strength" | null;
  readonly combination: string | null;
  readonly standard: string;
  readonly joints: readonly UpliftJointInfo[];
  readonly foundations: readonly { readonly id: string; readonly worst: UpliftForceInfo }[];
  readonly balance: readonly { readonly case: string; readonly rows: readonly { readonly what: string; readonly windLb: number; readonly trussNetLb: number; readonly deadLb: number }[] }[];
  /** Each uplift pressure: which wind it is (main system by either method, or components), the way it blows, its zone and coefficient, and how it was worked out where it was. */
  readonly pressures: readonly { readonly case: string; readonly method: "directional" | "envelope" | "components" | null; readonly direction: string | null; readonly zone: string | null; readonly coefficient: number | null; readonly framing: string; readonly members: readonly string[] | null; readonly psf: number; readonly how: string | null; readonly source: string }[];
  /** Whether ASCE 7-22's tornado loads apply. They are never worked out here: required or unknown leaves the path open. */
  readonly tornado: { readonly state: "none" | "not_required" | "required" | "unknown"; readonly why: string } | null;
  /** Shear wall chords with the paired uplift added. Pounds, up positive. */
  readonly chords: readonly { readonly chord: string; readonly wall: string; readonly case: string; readonly overturningLb: number; readonly upliftLb: number; readonly netLb: number; readonly holdDownLb: number | null; readonly status: "ok" | "over" | "unresolved"; readonly forces: readonly { readonly case: string; readonly netLb: number }[] }[];
  readonly members: readonly { readonly id: string; readonly on: string; readonly count: number; readonly turned: number; readonly status: "ok" | "over" | "unresolved"; readonly checks: readonly UpliftCheckInfo[] }[];
  /** Walls pulled up: panels that carry uplift with shear (SDPWS 2021 4.4), the bottom plate's detail, its bolts and washers. */
  readonly walls: readonly { readonly id: string; readonly label: string; readonly status: "ok" | "over" | "unresolved"; readonly checks: readonly UpliftCheckInfo[] }[];
  /** Wood under the straps and washers that hold it down. */
  readonly seats: readonly { readonly id: string; readonly on: string; readonly count: number; readonly pulled: number; readonly status: "ok" | "over" | "unresolved"; readonly checks: readonly UpliftCheckInfo[] }[];
  readonly footings: readonly { readonly id: string; readonly label: string; readonly contact: number | null; readonly status: "ok" | "over" | "unresolved"; readonly checks: readonly UpliftCheckInfo[] }[];
  /** Every link from the roof to the ground, with the case that governs it. `resolved` only when each is checked and holds. */
  readonly loadPath: { readonly resolved: boolean; readonly links: readonly { readonly step: string; readonly what: string; readonly on: string; readonly case: string; readonly demandLb: number | null; readonly capacityLb: number | null; readonly ratio: number | null; readonly status: string; readonly basis: "asd" | "strength" | null; readonly by: string }[]; readonly unresolved: readonly string[]; readonly notes: readonly string[] };
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<RoofUpliftSpec>({ gravityTransfer: true, basis: true, cases: true, resistingDead: true, wallWeight: true, trusses: true, site: true, lateral: true, members: true, footings: true, sheathing: true, solePlates: true, bearing: true, footingStrength: true, footingJoints: true, level: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const lb = (n: number) => Math.round(n / 4.4482216152605) + 0;
const forceInfo = (f: UpliftForce): UpliftForceInfo => ({ case: f.case, windLb: lb(f.wind), trussNetLb: lb(f.stated), deadLb: lb(f.dead), netLb: lb(f.net) });

const r2 = (n: number) => Math.round(n * 100) / 100;
const checkInfo = (i: UpliftItem): UpliftCheckInfo => ({ check: i.label, on: i.on, case: i.case, demand: r2(i.demand), capacity: i.capacity === null ? null : r2(i.capacity), unit: i.unit, ratio: i.ratio === null ? null : r2(i.ratio), status: i.status, basis: i.basis, ...(i.why ? { missing: i.why } : {}) });

function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isRoofUplift(el) ? el : fail(call, `there is no roof uplift set ${id}. Read components in the script's reads.`);
}
function info(ctx: ScriptContext, el: BimElement): RoofUpliftInfo {
  const path = upliftLoadPathOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.roofUpliftOf", `${el.id} is not a roof uplift set.`);
  const c = path.checks, r = c.uplift;
  return {
    id: r.id, complete: r.complete, basis: r.settings?.basis ?? null, combination: r.combination, standard: r.standard,
    joints: r.joints.map((j) => ({ id: j.id, kind: j.kind, in: j.in, label: j.label, jamb: j.jamb, to: `${j.to.kind} ${j.to.id}`, worst: forceInfo(j.worst), forces: j.forces.map(forceInfo) })),
    foundations: r.foundations.map((f) => ({ id: f.id, worst: forceInfo(f.worst) })),
    balance: r.balance.map((b) => ({ case: b.case, rows: b.rows.map((x) => ({ what: x.what, windLb: lb(x.wind), trussNetLb: lb(x.stated), deadLb: lb(x.dead) })) })),
    pressures: r.pressures.map((p) => ({ ...p, psf: r2(p.psf) })),
    tornado: r.tornado,
    walls: c.walls.map((w) => ({ id: w.id, label: w.label, status: w.status, checks: w.items.map(checkInfo) })),
    seats: c.seats.map((x) => ({ id: x.id, on: x.on, count: x.count, pulled: x.turned, status: x.status, checks: x.items.map(checkInfo) })),
    chords: c.chords.map((x) => ({ chord: x.chord, wall: x.wallId, case: x.worst.name, overturningLb: lb(x.worst.overturning), upliftLb: lb(x.worst.uplift), netLb: lb(x.worst.net), holdDownLb: x.holdDown ? lb(x.holdDown.n) : null, status: x.status, forces: x.forces.map((f) => ({ case: f.name, netLb: lb(f.net) })) })),
    members: c.members.map((m) => ({ id: m.id, on: m.on, count: m.count, turned: m.turned, status: m.status, checks: m.items.map(checkInfo) })),
    footings: c.footings.map((f) => ({ id: f.id, label: f.label, contact: f.contact === null ? null : r2(f.contact), status: f.status, checks: f.items.map(checkInfo) })),
    loadPath: { resolved: path.complete, unresolved: path.unresolved, notes: path.notes, links: path.links.map((l) => ({ step: l.step, what: l.what, on: l.on, case: l.case, demandLb: l.demand === null ? null : lb(l.demand), capacityLb: l.capacity === null ? null : lb(l.capacity), ratio: l.ratio === null ? null : r2(l.ratio), status: l.status, basis: l.basis, by: l.by })) },
    findings: [...r.findings, ...c.findings].map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}

export const roofUplift = {
  /**
   * State the uplift on framed roofs and what may be taken against it, to be carried down a gravity transfer's path.
   * Optional: `site` with a coefficient in place of a pressure (ASCE 7-16 or 7-22), `lateral` to add it to shear walls' overturning, `members` to
   * check what it bends the wrong way, `footings` to check what holds it down, `sheathing` for panels that carry uplift with shear, `solePlates`,
   * `bearing`, `footingStrength` and `footingJoints`. With the id of a set, rewrites it. It moves no framing. Returns its id.
   */
  roofUplift(ctx: ScriptContext, spec: RoofUpliftSpec): string {
    const call = "structural.roofUplift";
    assertKnownOptions(spec, SPEC, call);
    const { level, id: given, ...input } = spec;
    const elements = elementsOf(ctx);
    const path = elements[input.gravityTransfer];
    if (!path || !isGravityTransfer(path)) return fail(call, `${input.gravityTransfer} is not a gravity transfer set (structural.gravityTransfer).`);
    const encoded = roofUpliftValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const had = given === undefined ? undefined : elements[given];
    if (had) {
      if (!isRoofUplift(had)) fail(call, `${had.id} is a ${had.kind}, not a roof uplift set.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    if (path.kind !== "component" || path.placement?.kind !== "point") return fail(call, `${path.id} has no place on a level.`);
    if (level !== undefined && elements[level]?.kind !== "level") fail(call, `${level} is not a level.`);
    const id = given ?? ctx.id("roof-uplift");
    ctx.edit({
      type: "create_element", elementId: id, levelId: level ?? path.placement.levelId, kind: "component", category: ROOF_UPLIFT_CATEGORY, classId: ROOF_UPLIFT_CLASS,
      placement: { kind: "point", position: { x: path.placement.position.x - 1200, y: path.placement.position.y }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a set: the net uplift at each roof member end, truss bearing, stud line and post, by case; what reaches the foundations; the balance; the chords, members and footings checked with it; every link of the load path; and what is missing. */
  roofUpliftOf(ctx: ScriptContext, id: string): RoofUpliftInfo { return info(ctx, setElement(ctx, "structural.roofUpliftOf", id)); },
  /** Every roof uplift set in the model. */
  roofUplifts(ctx: ScriptContext): RoofUpliftInfo[] { return roofUpliftSets(elementsOf(ctx)).map((el) => info(ctx, el)); },
};
