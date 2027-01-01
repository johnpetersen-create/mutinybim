// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import {
  holdDownsOf, isLateralSystem, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, lateralReviewValues, lateralSettingValues, lateralSystemOf, lateralSystemPlacement, lateralSystems as systemsOf,
  type LateralBasis, type LateralDiaphragmSpec, type LateralLineSpec, type LateralOptions, type LateralWallType,
} from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.lateralSystem / lateralSystemOf / lateralSystems / reviewLateralSystem:
 * a house's lateral load path through its shear walls.
 *
 * The engineer states everything that is not geometry (or, with options.loads, the pressures, weights and coefficients the story forces are worked out from on every read): the basis (ASD or
 * strength), each diaphragm's story force in each direction for wind and
 * seismic, each with its source, the distribution (flexible, rigid, or semi_rigid: both, and the larger) and any
 * accidental eccentricity; the shear wall lines, each with its walls and their
 * shear wall types; and each type's allowables with their sources. On every
 * read the system is worked out from the model: each wall's full-height
 * segments between its openings, each diaphragm's forces to its lines (the
 * lever rule, or rigid with torsion), the collectors and chords, each
 * segment's unit shear, overturning and hold-down forces, the chords down
 * through the storeys and the base shears and uplifts at the footings.
 * Discontinuities and missing supports are findings, never fixed. Capacities
 * are compared only where stated, and only under a confirmed ASCE 7 Code of
 * Record. A wood structural panel wall or diaphragm may state its assembly and
 * the nominal unit shear of the SDPWS table instead: SDPWS 2021, under its own
 * Code of Record, then gives the capacity, the aspect ratio limits, the
 * nailing conditions and the deflection, takes a wall with openings whole (perforated, or force transfer around them),
 * and checks open fronts, torsional irregularity, story strength and story drift. No force or table value is looked up:
 * compare every result with the project's own calculations.
 */

export interface LateralSystemSpec {
  readonly basis: LateralBasis;
  readonly diaphragms: readonly LateralDiaphragmSpec[];
  readonly lines: readonly LateralLineSpec[];
  readonly wallTypes: Readonly<Record<string, LateralWallType>>;
  readonly options?: LateralOptions;
  /** Change this system; leave out to create one, on the lowest level of its walls. */
  readonly id?: string;
}

export interface LateralBothWays { readonly asStated: Measure; readonly reversed: Measure }
export interface LateralVertical extends LateralBothWays { readonly dead: Measure }

export interface LateralSystemInfo {
  readonly id: string;
  readonly complete: boolean;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  readonly review: { readonly state: "none" | "current" | "stale"; readonly changed: readonly string[]; readonly by: string | null; readonly date: string | null; readonly source: string | null };
  readonly cases: readonly string[];
  /** Each diaphragm's force, stated or worked out (`options.loads`), and where it came from. */
  readonly storyForces: readonly { readonly diaphragm: string; readonly direction: "x" | "y"; readonly kind: "wind" | "seismic"; readonly force: Measure; readonly source: string }[];
  readonly lines: readonly { readonly id: string; readonly direction: "x" | "y"; readonly supports: string; readonly standsOn: string; readonly countedLength: Measure; readonly forces: Readonly<Record<string, Measure>> }[];
  readonly segments: readonly { readonly id: string; readonly line: string; readonly wall: string; readonly type: string; readonly length: Measure; readonly height: Measure; readonly aspect: number; readonly counted: boolean; readonly why: string | null;
    /** Its force over this is its unit shear: its length, or less for a wall with openings taken whole (`method`). */
    readonly effectiveLength: Measure; readonly method: "segmented" | "perforated" | "ftao" }[];
  readonly demands: readonly { readonly segment: string; readonly case: string; readonly shear: Measure; readonly unitShear: Measure; readonly tension: Measure; readonly compression: Measure; readonly dead: Measure }[];
  readonly holdDowns: readonly { readonly segment: string; readonly end: "start" | "end"; readonly tension: Measure }[];
  /** Each chord's vertical force, compression positive: factored dead load plus lateral, as the case is stated and reversed; `dead` is the dead load in both. */
  readonly chords: readonly { readonly from: string; readonly case: string; readonly tension: Measure; readonly compression: Measure; readonly vertical: LateralVertical; readonly to: string }[];
  readonly collectors: readonly { readonly line: string; readonly case: string; readonly force: Measure | null }[];
  readonly diaphragms: readonly { readonly id: string; readonly case: string; readonly chord: Measure; readonly at: Measure; readonly span: string }[];
  /** Where each diaphragm's shear over its depth is greatest, away from openings: `at` is y for load in x, x for load in y. */
  readonly sections: readonly { readonly id: string; readonly case: string; readonly direction: "x" | "y"; readonly unitShear: Measure; readonly depth: Measure; readonly at: Measure }[];
  readonly torsion: readonly { readonly diaphragm: string; readonly case: string; readonly rigidityX: Measure | null; readonly rigidityY: Measure | null }[];
  /** Each footing's reaction in a case, all its chords at once: shear and vertical (compression positive, factored dead load plus lateral) as the case is stated, the vertical with the case reversed, and the envelope. */
  readonly foundations: readonly { readonly id: string; readonly case: string; readonly shearX: Measure; readonly shearY: Measure; readonly vertical: LateralVertical; readonly uplift: Measure; readonly compression: Measure; readonly from: readonly string[] }[];
  readonly equilibrium: readonly { readonly case: string; readonly applied: Measure; readonly atFoundations: Measure; readonly unresolved: Measure; readonly residual: Measure; readonly across: Measure;
    /** The counted segments' factored dead load, each load once, found again at the footings or reaching nothing. */
    readonly vertical: { readonly dead: Measure; readonly atFoundations: LateralBothWays; readonly unresolved: LateralBothWays; readonly residual: LateralBothWays } }[];
  readonly capacity: readonly { readonly check: string; readonly at: string; readonly kind: string; readonly demand: number; readonly capacity: number | null; readonly unit: string; readonly ratio: number | null; readonly status: string; readonly source: string | null;
    /** How SDPWS turned the stated nominal value into this capacity, factor by factor, or why it was not checked. */
    readonly how: string | null }[];
  /** The SDPWS Code of Record a wood structural panel design runs under; null when nothing is designed by it. */
  readonly sdpws: { readonly ok: boolean; readonly text: string } | null;
  /** SDPWS deflections at the stated forces, by term, not amplified: walls (Eq. 4.3-1) and diaphragms (Eq. 4.2-1). */
  readonly deflections: readonly { readonly at: string; readonly kind: string; readonly bending: Measure; readonly shear: Measure; readonly slip: Measure; readonly total: Measure }[];
  /** Each story's drift at the stated forces, not amplified: the walls' part and the diaphragm's, where they add to the most. torsionRatio: the greater edge over the average, rigid only. */
  readonly storyDrifts: readonly { readonly diaphragm: string; readonly case: string; readonly at: string; readonly walls: Measure; readonly diaphragmPart: Measure; readonly total: Measure; readonly storyHeight: Measure; readonly torsionRatio: number | null }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC_OPTIONS = knownOptionKeys<LateralSystemSpec>({ basis: true, diaphragms: true, lines: true, wallTypes: true, options: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const force = (n: number): Measure => measure("force", Math.round(n * 10) / 10, "N");
const bothWays = (v: { readonly asStated: number; readonly reversed: number }): LateralBothWays => ({ asStated: force(v.asStated), reversed: force(v.reversed) });
const inches = (n: number): Measure => measure("length", Math.round(n * 25.4 * 100) / 100, "mm");
const round = (v: number, unit: string): number => (unit === "in" || unit === "ratio" ? Math.round(v * 1000) / 1000 : Math.round(v * 10) / 10);
const length = (n: number): Measure => measure("length", Math.round(n), "mm");

function systemElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  if (el && isLateralSystem(el)) return el;
  return fail(call, `there is no lateral system ${id}. Read components in the script's reads.`);
}

function info(call: string, elements: Readonly<Record<string, BimElement>>, el: BimElement, units: UnitSystem | undefined): LateralSystemInfo {
  const r = lateralSystemOf(elements, el, units) ?? fail(call, `${el.id} is not a lateral system.`);
  return {
    id: el.id, complete: r.complete, codeOfRecord: r.codeOfRecord, review: r.review, cases: r.cases.map((c) => c.id),
    storyForces: r.settings.diaphragms.flatMap((d) => (["x", "y"] as const).flatMap((dir) => (["wind", "seismic"] as const).flatMap((kind) => {
      const at = d.forces[dir]?.[kind];
      return at ? [{ diaphragm: d.id, direction: dir, kind, force: measure("force", Math.round(at.lb * 44.482216152605) / 10, "N"), source: at.source }] : [];
    }))),
    lines: r.lines.map((l) => ({
      id: l.id, direction: l.dir, supports: l.diaphragmId, standsOn: l.standsOn.kind === "diaphragm" ? l.standsOn.id : l.standsOn.kind === "foundation" ? "footings" : l.standsOn.kind === "mixed" ? l.standsOn.on.join(" and ") : "nothing",
      countedLength: length(l.countedLengthMm), forces: Object.fromEntries(r.lineResults.filter((x) => x.lineId === l.id).map((x) => [x.caseId, force(x.force)])),
    })),
    segments: r.segments.map((s) => ({ id: s.id, line: s.lineId, wall: s.wallId, type: s.typeId, length: length(s.lengthMm), height: length(s.heightMm), aspect: Math.round(s.aspect * 1000) / 1000, counted: s.counted, why: s.why, effectiveLength: length(s.effectiveMm), method: s.whole?.method ?? "segmented" as const })),
    demands: r.demands.map((d) => ({ segment: d.segmentId, case: d.caseId, shear: force(d.shear), unitShear: measure("line_load", Math.round(d.unitShear * 1000 * 10) / 10, "N/m"), tension: force(d.tension), compression: force(d.compression), dead: force(d.dead) })),
    holdDowns: holdDownsOf(r).map((h) => ({ segment: h.segmentId, end: h.end, tension: force(h.tension) })),
    chords: r.chords.map((c) => ({ from: c.from, case: c.caseId, tension: force(c.tension), compression: force(c.compression), vertical: { ...bothWays(c.vertical), dead: force(c.vertical.dead) }, to: c.to.kind === "missing" ? `nothing: ${c.to.why}` : `${c.to.kind} ${c.to.id}` })),
    collectors: r.lineResults.map((x) => ({ line: x.lineId, case: x.caseId, force: x.collector ? force(x.collector.force) : null })),
    diaphragms: r.spans.map((s) => ({ id: s.diaphragmId, case: s.caseId, chord: force(s.chord), at: measure("length", s.at, "mm"), span: `${s.from ?? "edge"} to ${s.to ?? "edge"}` })),
    sections: r.sections.map((s) => ({ id: s.diaphragmId, case: s.caseId, direction: s.dir, unitShear: measure("line_load", Math.round(s.unitShear * 1000 * 10) / 10, "N/m"), depth: length(s.depth), at: length(s.at) })),
    torsion: r.torsion.map((t) => ({ diaphragm: t.diaphragmId, case: t.caseId, rigidityX: t.rigidity?.x != null ? length(t.rigidity.x) : null, rigidityY: t.rigidity?.y != null ? length(t.rigidity.y) : null })),
    foundations: r.foundations.map((f) => ({ id: f.id, case: f.caseId, shearX: force(f.shearX), shearY: force(f.shearY), vertical: { ...bothWays(f.vertical), dead: force(f.vertical.dead) }, uplift: force(f.uplift), compression: force(f.compression), from: f.from })),
    equilibrium: r.equilibrium.map((e) => ({ case: e.caseId, applied: force(e.applied), atFoundations: force(e.atFoundations), unresolved: force(e.unresolved), residual: force(e.residual), across: force(e.across), vertical: { dead: force(e.vertical.dead), atFoundations: bothWays(e.vertical.atFoundations), unresolved: bothWays(e.vertical.unresolved), residual: bothWays(e.vertical.residual) } })),
    capacity: r.capacity.map((c) => ({ check: c.what, at: c.subject, kind: c.kind, demand: round(c.demand, c.unit), capacity: c.how && c.capacity !== null ? round(c.capacity, c.unit) : c.capacity, unit: c.unit, ratio: c.ratio === null ? null : Math.round(c.ratio * 1000) / 1000, status: c.status, source: c.source, how: c.how ?? null })),
    sdpws: r.sdpws ? { ok: r.sdpws.ok, text: r.sdpws.ok ? `SDPWS ${r.sdpws.record.edition} (${r.sdpws.record.source})` : r.sdpws.reason } : null,
    deflections: [
      ...r.deflections.map((d) => ({ at: d.segmentId, kind: d.kind, bending: inches(d.bending), shear: inches(d.shear), slip: inches(d.slip), total: inches(d.total) })),
      ...r.diaphragmDeflections.map((d) => ({ at: `${d.diaphragmId} (${d.dir})`, kind: d.kind, bending: inches(d.bending), shear: inches(d.shear), slip: inches(d.slip), total: inches(d.total) })),
    ],
    storyDrifts: r.storyDrifts.map((d) => ({ diaphragm: d.diaphragmId, case: d.caseId, at: d.where, walls: inches(d.walls), diaphragmPart: inches(d.diaphragm), total: inches(d.total), storyHeight: inches(d.heightIn), torsionRatio: d.torsionRatio === null ? null : Math.round(d.torsionRatio * 1000) / 1000 })),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}

export const lateralSystem = {
  /**
   * Lay out a house's lateral system: the force basis, each diaphragm's stated story forces with their sources, the
   * engineer's shear wall lines and their walls' shear wall types, and each type's stated allowables. Calling it with
   * the id of a system rewrites it in place, which makes its review stale. Returns its id.
   */
  lateralSystem(ctx: ScriptContext, spec: LateralSystemSpec): string {
    const call = "structural.lateralSystem";
    assertKnownOptions(spec, SPEC_OPTIONS, call);
    const elements = elementsOf(ctx);
    for (const d of spec.diaphragms ?? []) {
      const el = elements[d.id];
      if (!el) fail(call, `diaphragm ${d.id} is not in the model. Read slabs and roofs in the script's reads.`);
    }
    for (const l of spec.lines ?? []) for (const w of l.walls ?? []) if (elements[w.wall]?.kind !== "wall") fail(call, `line ${l.id} lists ${w.wall}, which is not a wall. Read walls in the script's reads.`);
    const encoded = lateralSettingValues({ basis: spec.basis, diaphragms: spec.diaphragms, lines: spec.lines, wallTypes: spec.wallTypes, ...(spec.options ? { options: spec.options } : {}) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (spec.id !== undefined) {
      const had = elements[spec.id];
      if (had) {
        if (!isLateralSystem(had)) fail(call, `${spec.id} is a ${had.kind}, not a lateral system.`);
        ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
        return had.id;
      }
    }
    const place = lateralSystemPlacement(elements, spec.lines.flatMap((l) => l.walls.map((w) => w.wall)));
    if (!place) return fail(call, "no listed wall is on a level.");
    const first = spec.lines[0]?.walls[0]?.wall;
    const w = first ? elements[first] : undefined;
    const at = w?.kind === "wall" ? { x: w.start.x - 900, y: w.start.y - 900 } : { x: 0, y: 0 };
    const id = spec.id ?? ctx.id("lateral-system");
    ctx.edit({
      type: "create_element", elementId: id, levelId: place.levelId, kind: "component", category: LATERAL_SYSTEM_CATEGORY, classId: LATERAL_SYSTEM_CLASS,
      placement: { kind: "point", position: at, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /**
   * Read a lateral system as the model is now: its cases, lines and their forces, segments, segment demands (shear,
   * unit shear, hold-down tension, chord compression, in newtons), hold-downs, chord paths, collectors, diaphragm chord
   * forces, rigid torsion, footing reactions, equilibrium by case, the stated-capacity checks, findings and review state.
   */
  lateralSystemOf(ctx: ScriptContext, id: string): LateralSystemInfo {
    const call = "structural.lateralSystemOf";
    return info(call, elementsOf(ctx), systemElement(ctx, call, id), unitsOf(ctx));
  },

  /** Every lateral system in the model. */
  lateralSystems(ctx: ScriptContext): LateralSystemInfo[] {
    const elements = elementsOf(ctx);
    return systemsOf(elements).map((el) => info("structural.lateralSystems", elements, el, unitsOf(ctx)));
  },

  /**
   * Record an engineer's review of the system as the model is now: who, when, against what, and the connections they
   * verified (segment ends "A-W1-1:start", footing ids, or ["*"]). A change to the geometry, the forces or the
   * capacities makes it stale. The engineer's own act: a script only records it.
   */
  reviewLateralSystem(ctx: ScriptContext, id: string, review: { readonly by: string; readonly date: string; readonly source: string; readonly verified: readonly string[] }): void {
    const call = "structural.reviewLateralSystem";
    assertKnownOptions(review, knownOptionKeys<typeof review>({ by: true, date: true, source: true, verified: true }), call);
    const el = systemElement(ctx, call, id);
    const read = lateralSystemOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${id} is not a lateral system.`);
    if (typeof review.by !== "string" || review.by.trim().length < 2) fail(call, "by names the reviewing engineer.");
    if (typeof review.date !== "string" || review.date.trim().length < 4) fail(call, "date is the review's date (2026-12-23).");
    if (typeof review.source !== "string" || review.source.trim().length < 3) fail(call, "source says what was reviewed (calculation package, drawing set).");
    if (!Array.isArray(review.verified)) fail(call, "verified is a list of chord ends and footing ids, or [\"*\"].");
    const known = new Set([...read.chords.map((c) => c.from), ...read.foundations.map((f) => f.id)]);
    for (const v of review.verified) if (v !== "*" && !known.has(v)) fail(call, `${v} is not a chord end or footing of this system.`);
    if (!read.complete && review.verified.includes("*")) fail(call, "the system has errors (forces reaching nothing, demands over capacity or no confirmed code of record): verify named connections only, not [\"*\"].");
    const encoded = lateralReviewValues({ by: review.by.trim(), date: review.date.trim(), source: review.source.trim(), ...read.signatures }, review.verified);
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
  },
};
