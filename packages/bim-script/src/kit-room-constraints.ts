// SPDX-License-Identifier: Apache-2.0
import { roomConstraints as readRoomConstraints } from "@permitzip/bim-pack-architecture";
import type { BimElement, ModelState, Vec2 } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `building.roomConstraints` (#2289): one read of what a layout in a room has to work round, as typed
 * geometry, for an assistant writing a layout script. The geometry is the architecture add-on's
 * `roomConstraints`: bodies from the same band read as `building.pathOfTravel`, door swings as the plan
 * draws them, placed parts' clearances.
 */

/** What `building.roomConstraints` reads. */
export interface RoomConstraintsSpec {
  /** The room: a space's id, or its number when only one live space has it. */
  readonly space: string;
  /** The top of the band of heights read above the floor (default 2000 mm). */
  readonly height?: Measure;
  /** The bottom of the band: lower things are stepped over (default 50 mm). */
  readonly floorClearance?: Measure;
  /** How deep each door's clear path reaches into the room from the wall face (default 48 in., 1219.2 mm; a layout default, not a code value). */
  readonly approach?: Measure;
}

export interface RoomConstraintsDoorLeaf {
  readonly hinge: PlanPoint;
  readonly closed: PlanPoint;
  readonly open: PlanPoint;
  readonly radius: Measure;
  /** The quarter disc the leaf sweeps. */
  readonly outline: readonly PlanPoint[];
  readonly intoRoom: boolean;
}

export interface RoomConstraintsDoor {
  readonly id: string;
  readonly mark: string;
  readonly wall: string;
  readonly center: PlanPoint;
  /** Unit vectors (plain numbers): along the wall, and square to it into the room. */
  readonly along: { readonly x: number; readonly y: number };
  readonly into: { readonly x: number; readonly y: number };
  /** As stored: nominal, not a measured clear width. */
  readonly width: Measure;
  readonly operation: string;
  /** in / out / both (double-acting, or leaves either way) / none (slides, folds, rolls, revolves) / unknown (not read). */
  readonly swing: "in" | "out" | "both" | "none" | "unknown";
  readonly leaves: readonly RoomConstraintsDoorLeaf[];
  /** The door's width, from the wall face into the room `approach` deep. */
  readonly clearPath: readonly PlanPoint[];
}

export interface RoomConstraintsWindow {
  readonly id: string;
  readonly mark: string;
  readonly wall: string;
  readonly center: PlanPoint;
  readonly along: { readonly x: number; readonly y: number };
  readonly into: { readonly x: number; readonly y: number };
  readonly width: Measure;
  /** Above the level's floor. */
  readonly sill: Measure;
  readonly head: Measure;
}

export interface RoomConstraintsObstruction {
  readonly id: string;
  /** The element's kind, or a component's category (furniture, casework). */
  readonly kind: string;
  readonly label: string;
  /** Each convex piece of its body in the band that overlaps the room. */
  readonly outlines: readonly (readonly PlanPoint[])[];
  /** Room floor its pieces cover. */
  readonly insideArea: Measure;
  /** outer: read as a hull that can be larger than the body. */
  readonly grade: "exact" | "outer";
}

/** A zone to keep new furniture out of. Shaped like a `building.pathOfTravel` keepOut, so it can be passed there. */
export interface RoomConstraintsKeepOut {
  readonly id: string;
  readonly source: "door_swing" | "door_path" | "part_clearance";
  /** The door or part it belongs to. */
  readonly of: string;
  readonly label: string;
  /** Convex. */
  readonly outline: readonly PlanPoint[];
  /** What stands in it now (ids; the door's own wall and the part itself are not counted). */
  readonly standing: readonly string[];
}

export interface RoomConstraintsResult {
  readonly space: string;
  readonly number: string;
  readonly name: string;
  readonly level: string;
  readonly band: { readonly bottom: Measure; readonly top: Measure };
  readonly approach: Measure;
  /** The first (largest) ring of the floor, and every ring (a space made of several rooms has several). */
  readonly outline: readonly PlanPoint[];
  readonly outlines: readonly (readonly PlanPoint[])[];
  readonly area: Measure;
  readonly doors: readonly RoomConstraintsDoor[];
  readonly windows: readonly RoomConstraintsWindow[];
  readonly obstructions: readonly RoomConstraintsObstruction[];
  readonly keepOut: readonly RoomConstraintsKeepOut[];
  /** Elements on the level that should have a body the read could not take. While any is listed, nothing is called clear. */
  readonly unread: readonly string[];
  /** True when nothing on the level went unread and every obstruction is read as its own shape. */
  readonly complete: boolean;
}

const OPTIONS = knownOptionKeys<RoomConstraintsSpec>({ space: true, height: true, floorClearance: true, approach: true });
const HELPER = "building.roomConstraints";

const len = (mmv: number): Measure => measure("length", Math.round(mmv * 10) / 10, "mm");
const pt = (p: Vec2): PlanPoint => ({ x: len(p.x), y: len(p.y) });
const ring = (r: readonly Vec2[]): PlanPoint[] => r.map(pt);
const unit = (v: Vec2) => ({ x: Math.round(v.x * 1e6) / 1e6, y: Math.round(v.y * 1e6) / 1e6 });

function lengthMm(m: Measure | undefined, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`${HELPER}: ${what} is a length, like units.mm(2000).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) throw new ScriptRunError(`${HELPER}: ${what} must be a finite length.`);
  return v;
}

const live = (el: BimElement | undefined): el is BimElement => !!el && !("deleted" in el && el.deleted === true);

/** A space from its id or number. `helper` is the kit function named in a refusal. */
export function spaceIdOf(model: ModelState, ref: unknown, helper = HELPER): string {
  if (typeof ref !== "string" || ref.trim() === "") throw new ScriptRunError(`${helper} needs a space: its id or number.`);
  const direct: BimElement | undefined = model.elements[ref];
  if (direct?.kind === "space") {
    if (live(direct)) return ref;
    throw new ScriptRunError(`${helper}: space "${ref}" was deleted.`);
  }
  const want = ref.trim().toLowerCase();
  const hits = Object.values(model.elements).filter((el) => live(el) && el.kind === "space" && typeof el.number === "string" && el.number.trim().toLowerCase() === want);
  const [only] = hits;
  if (only && hits.length === 1) return only.id;
  throw new ScriptRunError(hits.length > 1 ? `${helper}: ${hits.length} spaces are numbered "${ref}". Give the space's id.` : `${helper}: no space "${ref}" in the model. Give a space's id or number.`);
}

/**
 * What a layout in one room works round: its outline, its doors (leaf swings as the plan draws them, and a clear
 * path in from each), its windows, everything already standing on its floor in the band, and keep-clear zones
 * (door swings into the room, door clear paths, placed parts' clearances) with what stands in each now. Read it
 * before placing anything, and again after, to show the person that nothing new stands in a keep-clear zone.
 * It knows no code and judges nothing. Needs the whole model: declare reads: { all: true }. Read-only.
 */
export function roomConstraints(ctx: ScriptContext, spec: RoomConstraintsSpec): RoomConstraintsResult {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${HELPER} needs { space }.`);
  assertKnownOptions(spec, OPTIONS, HELPER);
  return onCompleteWorking(ctx, HELPER, (model) => {
    const spaceId = spaceIdOf(model, spec.space);
    const bottomMm = spec.floorClearance !== undefined ? lengthMm(spec.floorClearance, "floorClearance") : 50;
    const topMm = spec.height !== undefined ? lengthMm(spec.height, "height") : 2000;
    if (!(bottomMm >= 0 && topMm > bottomMm)) throw new ScriptRunError(`${HELPER}: height must be above floorClearance, and floorClearance at least 0.`);
    const approachMm = spec.approach !== undefined ? lengthMm(spec.approach, "approach") : undefined;
    if (approachMm !== undefined && !(approachMm > 0)) throw new ScriptRunError(`${HELPER}: approach must be above zero.`);
    let r;
    try {
      r = readRoomConstraints(model, { spaceId, band: { bottomMm, topMm }, ...(approachMm !== undefined ? { approachMm } : {}) });
    } catch (error) {
      throw new ScriptRunError(`${HELPER}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const largest = [...r.outlines].sort((a, b) => area(b) - area(a))[0] ?? [];
    return {
      space: r.spaceId, number: r.number, name: r.name, level: r.levelId,
      band: { bottom: len(r.bandMm.bottom), top: len(r.bandMm.top) }, approach: len(r.approachMm),
      outline: ring(largest), outlines: r.outlines.map(ring), area: measure("area", r.areaMm2 / 1e6, "m2"),
      doors: r.doors.map((d) => ({
        id: d.id, mark: d.mark, wall: d.wallId, center: pt(d.center), along: unit(d.along), into: unit(d.into), width: len(d.widthMm), operation: d.operation, swing: d.swing,
        leaves: d.leaves.map((l) => ({ hinge: pt(l.hinge), closed: pt(l.closed), open: pt(l.open), radius: len(l.radiusMm), outline: ring(l.outline), intoRoom: l.intoRoom })),
        clearPath: ring(d.clearPath),
      })),
      windows: r.windows.map((w) => ({ id: w.id, mark: w.mark, wall: w.wallId, center: pt(w.center), along: unit(w.along), into: unit(w.into), width: len(w.widthMm), sill: len(w.sillMm), head: len(w.headMm) })),
      obstructions: r.obstructions.map((o) => ({ id: o.id, kind: o.kind, label: o.label, outlines: o.outlines.map(ring), insideArea: measure("area", o.insideMm2 / 1e6, "m2"), grade: o.grade })),
      keepOut: r.keepOut.map((k) => ({ id: k.id, source: k.source, of: k.of, label: k.label, outline: ring(k.outline), standing: k.standing })),
      unread: r.unread,
      complete: r.complete,
    };
  }, `${HELPER} reads everything standing on the room's level, so a zone never looks clear past something unread. Set reads: { all: true } and run the script again.`);
}

function area(r: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i] ?? { x: 0, y: 0 }, b = r[(i + 1) % r.length] ?? { x: 0, y: 0 };
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s / 2);
}
