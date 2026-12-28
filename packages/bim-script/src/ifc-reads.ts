// SPDX-License-Identifier: Apache-2.0
import { flexLengthMm, flexPoints, measuredTapDepth, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";

/** One fitting on a pipe or duct run, as `ifc.fittings` reads it. */
export interface IfcRunFitting {
  readonly elementId: string;
  /** elbow, transition, tap, tee, wye, cap, offset or accessory. */
  readonly fittingType: string;
  /** Measured distance from the trunk face to the straight branch, mm. Null when unknown or superseded by a family. */
  readonly tapDepthMm: number | null;
  readonly label: string;
  /** Its GlobalId in the file it was imported from; null when it was drawn here. */
  readonly ifcGlobalId: string | null;
  /** Fitting position in mm, with z relative to the level. A measured cap reports its closing face. The run end stays at the joint. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** On the run's `start` or `end` (an elbow, transition or cap), or `branch` (a tap, tee or wye on the run). */
  readonly on: "start" | "end" | "branch";
  /**
   * A branch's place on the run: `s` along it from its start, mm; `face` it leaves through (`left`, `right`, `top`,
   * `bottom`, or a riser's level direction as `dir`); `t` across that face from its centre line, mm (0: on it).
   */
  readonly branch?: { readonly s: number; readonly face: string; readonly t: number; readonly dir?: { readonly x: number; readonly y: number } };
  /**
   * An elbow, transition or cap on the run's start or end: how steeply its openings point, inches of rise per foot of
   * plan, from the steepest opening that isn't plumb (0: level). A reducer laid along a draining run reports the run's
   * fall. Absent on a branch and when every opening is plumb.
   */
  readonly pitchInPerFt?: number;
}

/** The fittings on a pipe or duct run, as `ifc.fittings` reads them. */
export interface IfcRunFittingsRead {
  readonly runId: string;
  /** The run's GlobalId in the file it was imported from; null when it was drawn here. */
  readonly ifcGlobalId: string | null;
  /** At its start, then its branches along it, then at its end. */
  readonly fittings: readonly IfcRunFitting[];
}

export const globalIdOf = (el: object): string | null => {
  const id = "provenance" in el ? (el.provenance as { ifcGlobalId?: unknown } | undefined)?.ifcGlobalId : undefined;
  return typeof id === "string" ? id : null;
};

/** The steepest non-plumb opening's rise per foot of plan, inches, to 0.001; the fitting unchanged when every opening is plumb. */
function withPitch(base: IfcRunFitting, f: RunFitting): IfcRunFitting {
  const pitches = f.ports.flatMap((p) => {
    const plan = Math.hypot(p.direction.x, p.direction.y);
    return plan > 1e-6 ? [(Math.abs(p.direction.z) / plan) * 12] : [];
  });
  return pitches.length > 0 ? { ...base, pitchInPerFt: Math.round(Math.max(...pitches) * 1000) / 1000 } : base;
}

/** Project the authorized run and its fittings into detached script values. */
export function readRunFittings(model: ModelState, run: RunSegment): IfcRunFittingsRead {
  const r = (n: number) => Math.round(n * 10) / 10;
  const read = (id: string | undefined, on: IfcRunFitting["on"]): IfcRunFitting[] => {
    const f = id ? model.elements[id] : undefined;
    if (!f || f.kind !== "run_fitting" || ("deleted" in f && f.deleted)) return [];
    const base = { elementId: f.id, fittingType: f.fittingType, tapDepthMm: measuredTapDepth(f), label: f.label, ifcGlobalId: globalIdOf(f), at: { x: r(f.position.x), y: r(f.position.y), z: r(f.position.z) }, on };
    const h = on === "branch" ? f.host : undefined;
    if (!h || h.segmentId !== run.id) return on === "branch" ? [] : [withPitch(base, f)];
    const face = h.dir ? "level" : h.face ?? (h.side > 0 ? "left" : "right");
    return [{ ...base, branch: { s: r(h.s), face, t: r(h.t ?? 0), ...(h.dir ? { dir: { x: h.dir.x, y: h.dir.y } } : {}) } }];
  };
  const branches = run.branches.flatMap((id) => read(id, "branch")).sort((a, b) => (a.branch?.s ?? 0) - (b.branch?.s ?? 0));
  return { runId: run.id, ifcGlobalId: globalIdOf(run), fittings: [...read(run.links.start?.elementId, "start"), ...branches, ...read(run.links.end?.elementId, "end")] };
}

/** A flex duct's centreline and joins, as `ifc.flex` reads it: what an IFC export writes as its Axis and a re-import reads back. */
export interface IfcFlexRead {
  readonly runId: string;
  /** Its GlobalId in the file it was imported from; null when it was drawn here. */
  readonly ifcGlobalId: string | null;
  readonly diameterMm: number;
  /** Along its curve, mm. */
  readonly lengthMm: number;
  /** Its start, every sample along its curve, its end: mm, z from its level. The export's Axis polyline is these points. */
  readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  /** What each end joins (an element and its port), or null when that end is open. */
  readonly joined: {
    readonly start: { readonly elementId: string; readonly port: string } | null;
    readonly end: { readonly elementId: string; readonly port: string } | null;
  };
}

/** A flex run as detached script values; null for a rigid run, which has no curve to read. */
export function readFlex(run: RunSegment): IfcFlexRead | null {
  if (!run.flex || run.size.shape !== "round") return null;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const link = (end: "start" | "end") => {
    const l = run.links[end];
    return l ? { elementId: l.elementId, port: l.port } : null;
  };
  return {
    runId: run.id,
    ifcGlobalId: globalIdOf(run),
    diameterMm: run.size.diameter,
    lengthMm: Math.round(flexLengthMm(run) * 10) / 10,
    points: flexPoints(run).map((p) => ({ x: r(p.x), y: r(p.y), z: r(p.z) })),
    joined: { start: link("start"), end: link("end") },
  };
}
