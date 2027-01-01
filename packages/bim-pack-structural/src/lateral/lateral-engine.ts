// SPDX-License-Identifier: Apache-2.0
import { bandArea, bandSecondMoment, extentAlong, otherDirection, perpOf, perpRange, shapeArea, type DiaphragmShape, type LateralDirection } from "./lateral-geometry";

/**
 * The lateral engine: statics on what it is given, nothing read from a model.
 *
 * One storey under one load case at a time. A diaphragm takes the force the
 * engineer states at its level (spread over its net plan area) and the shears
 * the lines of the storey above hand down onto it (each at its line's
 * position), and gives them to the lines that support it:
 *
 * - flexible: in each direction, a chain of simple spans between that
 *   direction's lines. A load between two lines goes to them by the lever rule;
 *   area beyond an outer line is an overhang of the end span (reported): by the
 *   same rule, the outer line takes its force and its moment, and the next line
 *   in is relieved, so the moment is zero at the free edge. A concentrated load
 *   beyond the outer line is refused: a cantilevered diaphragm carrying a line
 *   from above is not handled. With one line in a direction, load that is not
 *   centred on it is refused: a flexible diaphragm can't hold that moment.
 * - rigid: the diaphragm moves as one body (two translations and a rotation)
 *   on the lines of both directions, each as a spring whose stiffness is given
 *   (the reader passes the line's counted full-height length: an assumption the
 *   engineer elects). Torsion from the load's offset from the centre of
 *   rigidity, and any accidental torsion the reader adds, is shared by every
 *   line. Fewer than three lines, or all in one direction or concurrent, cannot
 *   hold a rigid diaphragm: refused.
 *
 * In either, each direction's diaphragm is then a beam across its lines: its
 * moment from the loads and the line forces gives the chord force (moment over
 * the diaphragm's depth there), and each line's force over the diaphragm's
 * extent along it gives the diaphragm's unit shear at the line. Between the
 * lines the shear at every section over the depth there is worked out too: a
 * neck in the plan, two lines on one gridline or a heavy load from above can
 * need more there than at any line. In a rigid diaphragm the cross lines'
 * forces are in the moment as well, handed over evenly along their extents, as
 * collectors take them; a couple adds nothing to the shear. Forces are in
 * N, lengths in mm, force signed along the direction's positive axis.
 */

export interface StoryLine {
  readonly id: string;
  readonly dir: LateralDirection;
  /** Where the line is, across its direction (y for an x line). */
  readonly position: number;
  /** Its relative stiffness for a rigid diaphragm (counted full-height length, mm); 0 carries nothing. */
  readonly stiffness: number;
}

export interface PointLoad {
  readonly dir: LateralDirection;
  /** Where it acts, across its direction. */
  readonly position: number;
  /** N, signed. */
  readonly force: number;
  /** What hands it down ("line B, storey above"). */
  readonly from: string;
}

export interface StoryCaseInput {
  readonly diaphragmId: string;
  readonly shape: DiaphragmShape;
  readonly distribution: "flexible" | "rigid";
  readonly lines: readonly StoryLine[];
  /** The force stated at this diaphragm for the case, spread over its net area. */
  readonly stated: { readonly dir: LateralDirection; readonly force: number } | null;
  /** Accidental torsion added about the vertical axis, N·mm (counter-clockwise positive): rigid only. */
  readonly accidentalMoment: number;
  readonly points: readonly PointLoad[];
}

export interface DiaphragmSpan {
  readonly dir: LateralDirection;
  /** The lines each side; null for a cantilever past the outer line. */
  readonly from: string | null;
  readonly to: string | null;
  readonly c0: number;
  readonly c1: number;
  /** The moment, N·mm, where the chord force is greatest, and where that is. */
  readonly moment: number;
  readonly at: number;
  /** The diaphragm's depth there (its extent along the lines), mm. */
  readonly depth: number;
  /** The greatest chord force in the span, N: moment over depth plus half the axial force in magnitude. The critical section can lie away from the peak moment. */
  readonly chord: number;
  /** The greatest moment in the span, N·mm, and where. */
  readonly peakMoment: number;
  readonly peakAt: number;
}

/** Where a direction's shear over the depth is greatest, away from openings (`diaphragmOpenings` has those). */
export interface DiaphragmSection {
  readonly dir: LateralDirection;
  /** N/mm. */
  readonly unitShear: number;
  /** The shear there, N, and the depth it is spread over, mm. */
  readonly shear: number;
  readonly depth: number;
  /** Where it is, across the lines. */
  readonly at: number;
}

export interface EngineFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly ids: readonly string[];
}

export interface StoryCaseResult {
  /** Each line's force, N, signed along its direction. */
  readonly lineForces: ReadonlyMap<string, number>;
  /** The diaphragm's unit shear at each line, N/mm (force over its extent along the line). */
  readonly unitShear: ReadonlyMap<string, number>;
  /** Each line's extent of diaphragm along it, as along-intervals: one interval, or several where it crosses holes or notches. */
  readonly extents: ReadonlyMap<string, readonly (readonly [number, number])[]>;
  readonly spans: readonly DiaphragmSpan[];
  /** The hardest-worked section in each direction that has shear. None where load is left that no line takes. */
  readonly sections: readonly DiaphragmSection[];
  /** Load no line takes. */
  readonly unresolved: readonly { readonly dir: LateralDirection; readonly force: number; readonly why: string }[];
  readonly applied: { readonly x: number; readonly y: number; readonly moment: number };
  readonly resisted: { readonly x: number; readonly y: number; readonly moment: number };
  /** Rigid: the centre of rigidity, where the lines' stiffness can say. */
  readonly rigidity: { readonly x: number | null; readonly y: number | null } | null;
  readonly findings: readonly EngineFinding[];
}

/** A point load this close past the outer line is taken by it; farther is a cantilever, refused. */
export const OUTER_SLACK_MM = 150;
/** Lines of a direction this close across are one support (their force shared by stiffness). */
const SAME_LINE_MM = 50;
/** Slices of each span for the moment diagram, between the stations where the chord force can peak. */
const SLICES = 48;
/** A station this far either side of a kink or a change of depth reads each side of it. */
const STATION_STEP_MM = 0.5;
/** N·mm in a lb·ft, for messages. */
const LBFT_NMM = 4.4482216152605 * 304.8;

interface Support { readonly position: number; readonly lines: readonly StoryLine[] }

function supportsOf(lines: readonly StoryLine[], dir: LateralDirection): Support[] {
  const own = lines.filter((l) => l.dir === dir && l.stiffness > 0).sort((a, b) => a.position - b.position);
  const out: { position: number; lines: StoryLine[] }[] = [];
  for (const l of own) {
    const last = out[out.length - 1];
    if (last && l.position - last.position <= SAME_LINE_MM) last.lines.push(l);
    else out.push({ position: l.position, lines: [l] });
  }
  return out;
}

const moment0 = (dir: LateralDirection, force: number, position: number, about: number) => (dir === "x" ? -force * (position - about) : force * (position - about));

/** Solve a 3 by 3 system; null when singular. */
function solve3(a: number[][], b: number[]): number[] | null {
  const m = a.map((row, i) => [...row, b[i] as number]);
  const scale = Math.max(...m.flatMap((r) => r.slice(0, 3).map(Math.abs)), 1e-30);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs((m[r] as number[])[c] as number) > Math.abs((m[p] as number[])[c] as number)) p = r;
    if (Math.abs((m[p] as number[])[c] as number) < 1e-9 * scale) return null;
    [m[c], m[p]] = [m[p] as number[], m[c] as number[]];
    const row = m[c] as number[];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const other = m[r] as number[];
      const f = (other[c] as number) / (row[c] as number);
      for (let k = c; k < 4; k++) other[k] = (other[k] as number) - f * (row[k] as number);
    }
  }
  return [0, 1, 2].map((i) => ((m[i] as number[])[3] as number) / ((m[i] as number[])[i] as number));
}

export function solveStoryCase(input: StoryCaseInput): StoryCaseResult {
  const findings: EngineFinding[] = [];
  const unresolved: { dir: LateralDirection; force: number; why: string }[] = [];
  const forces = new Map<string, number>();
  for (const l of input.lines) forces.set(l.id, 0);
  const whole = shapeArea(input.shape);
  const q = input.stated && whole.area > 0 ? input.stated.force / whole.area : 0;
  if (input.stated && Math.abs(input.stated.force) > 0 && whole.area <= 0) unresolved.push({ dir: input.stated.dir, force: input.stated.force, why: `diaphragm ${input.diaphragmId} has no plan area to carry its force` });
  const applied = { x: 0, y: 0, moment: input.distribution === "rigid" ? input.accidentalMoment : 0 };
  if (input.stated) applied[input.stated.dir] += input.stated.force;
  for (const p of input.points) {
    applied[p.dir] += p.force;
    applied.moment += moment0(p.dir, p.force, p.position, p.dir === "x" ? whole.cy : whole.cx);
  }
  let rigidity: StoryCaseResult["rigidity"] = null;
  const refused = new Set<LateralDirection>();

  if (input.distribution === "flexible") {
    if (input.accidentalMoment !== 0) findings.push({ code: "torsion-flexible", severity: "info", ids: [input.diaphragmId], message: `Diaphragm ${input.diaphragmId} is flexible: accidental torsion does not apply to it and is not added.` });
    for (const dir of ["x", "y"] as const) {
      const sup = supportsOf(input.lines, dir);
      const uniform = input.stated?.dir === dir ? q : 0;
      const pts = input.points.filter((p) => p.dir === dir);
      if (!sup.length) {
        const total = (input.stated?.dir === dir ? input.stated.force : 0) + pts.reduce((s, p) => s + p.force, 0);
        if (Math.abs(total) > 1e-6) unresolved.push({ dir, force: total, why: `no shear wall line in ${dir} supports diaphragm ${input.diaphragmId}` });
        continue;
      }
      const give = (s: Support, f: number) => {
        const k = s.lines.reduce((t, l) => t + l.stiffness, 0);
        for (const l of s.lines) forces.set(l.id, (forces.get(l.id) ?? 0) + (f * l.stiffness) / k);
      };
      const [lo, hi] = perpRange(input.shape, dir);
      const first = sup[0] as Support;
      const last = sup[sup.length - 1] as Support;
      // Every load as it acts: the uniform force band by band (each at its centroid), and the points where they land.
      const loads: { readonly f: number; readonly at: number }[] = [];
      if (uniform !== 0) {
        const before = bandArea(input.shape, dir, lo - 1, first.position);
        const after = bandArea(input.shape, dir, last.position, hi + 1);
        if (before.area > 0) loads.push({ f: uniform * before.area, at: before.at });
        if (after.area > 0) loads.push({ f: uniform * after.area, at: after.at });
        // An edge within OUTER_SLACK_MM of its line (the wall's own half-thickness, a rim) is the line's edge, not a cantilever.
        for (const [what, a, s, reach] of [["before", before.area, first, first.position - lo], ["past", after.area, last, hi - last.position]] as const) {
          if (reach > OUTER_SLACK_MM && a > 0.005 * whole.area) findings.push({ code: "diaphragm-cantilever", severity: "warning", ids: [input.diaphragmId, ...s.lines.map((l) => l.id)], message: `Diaphragm ${input.diaphragmId} reaches ${Math.round(a / 92903)} ft² ${what} line ${s.lines.map((l) => l.id).join("/")} in ${dir}: that area is carried as an overhang of the end span, so the line takes its force and its moment and the next line in is relieved. The overhang's own shear and chord are checked only where the diaphragm states its SDPWS assembly.` });
        }
        for (let i = 0; i + 1 < sup.length; i++) {
          const band = bandArea(input.shape, dir, (sup[i] as Support).position, (sup[i + 1] as Support).position);
          if (band.area > 0) loads.push({ f: uniform * band.area, at: band.at });
        }
      }
      for (const p of pts) {
        if (p.position < first.position - OUTER_SLACK_MM || p.position > last.position + OUTER_SLACK_MM) {
          unresolved.push({ dir, force: p.force, why: `${p.from} lands on diaphragm ${input.diaphragmId} beyond its outer line in ${dir}: a cantilevered diaphragm carrying a line above is not handled` });
          continue;
        }
        loads.push({ f: p.force, at: p.position });
      }
      if (sup.length === 1) {
        // One line takes the force, but nothing in this direction holds the moment of load that is off it.
        const net = loads.reduce((t, l) => t + l.f, 0);
        const turn = loads.reduce((t, l) => t + l.f * (l.at - first.position), 0);
        const scale = loads.reduce((t, l) => t + Math.abs(l.f), 0) * Math.max(hi - lo, 1);
        if (Math.abs(turn) > 1e-3 * scale) {
          unresolved.push({ dir, force: net, why: `diaphragm ${input.diaphragmId} is flexible and only line ${first.lines.map((l) => l.id).join("/")} holds it in ${dir}: its load is not centred on that line, and as a flexible diaphragm nothing in ${dir} holds the moment that leaves (${Math.round(Math.abs(turn) / LBFT_NMM)} lb·ft). Add a second line in ${dir}, or make the diaphragm rigid` });
          refused.add(dir);
          continue;
        }
        give(first, net);
        continue;
      }
      for (const l of loads) {
        // Between two lines, the lever rule. Past an outer line, the end span with its overhang: the same rule carried
        // on (w outside 0..1), so the outer line takes the load and its moment and the next line in is pulled back.
        const k = sup.findIndex((_, j) => j + 1 < sup.length && l.at <= (sup[j + 1] as Support).position);
        const i = k < 0 ? sup.length - 2 : k;
        const a = sup[i] as Support;
        const b = sup[i + 1] as Support;
        const w = (l.at - a.position) / (b.position - a.position);
        give(a, l.f * (1 - w));
        give(b, l.f * w);
      }
    }
  } else {
    // Rigid: about the diaphragm's centroid, for conditioning.
    const live = input.lines.filter((l) => l.stiffness > 0);
    const ox = whole.cx;
    const oy = whole.cy;
    let kxx = 0, kyy = 0, kxt = 0, kyt = 0, ktt = 0;
    for (const l of live) {
      if (l.dir === "x") {
        const r = l.position - oy;
        kxx += l.stiffness; kxt += -l.stiffness * r; ktt += l.stiffness * r * r;
      } else {
        const r = l.position - ox;
        kyy += l.stiffness; kyt += l.stiffness * r; ktt += l.stiffness * r * r;
      }
    }
    // Solve for displacement at the stiffness-weighted RMS radius. Otherwise
    // the rotational coefficient (stiffness times mm²) sets the pivot tolerance
    // for translations, so simply enlarging a stable square can reject it.
    const radius = ktt > 0 ? Math.sqrt(ktt / (kxx + kyy)) : 1;
    const tx = kxt / radius, ty = kyt / radius;
    const u = solve3([[kxx, 0, tx], [0, kyy, ty], [tx, ty, ktt / radius / radius]], [applied.x, applied.y, applied.moment / radius]);
    if (!u || live.length < 3) {
      unresolved.push(...(["x", "y"] as const).filter((d) => Math.abs(applied[d]) > 1e-6).map((dir) => ({ dir, force: applied[dir], why: `diaphragm ${input.diaphragmId} is rigid but its lines can't hold it: it needs lines in both directions, not all through one point, to resist torsion` })));
    } else {
      const [ux = 0, uy = 0, rotationAtRadius = 0] = u;
      const th = rotationAtRadius / radius;
      for (const l of live) forces.set(l.id, l.dir === "x" ? l.stiffness * (ux - th * (l.position - oy)) : l.stiffness * (uy + th * (l.position - ox)));
      const sx = live.filter((l) => l.dir === "y").reduce((s, l) => s + l.stiffness, 0);
      const sy = live.filter((l) => l.dir === "x").reduce((s, l) => s + l.stiffness, 0);
      rigidity = {
        x: sx > 0 ? live.filter((l) => l.dir === "y").reduce((s, l) => s + l.stiffness * l.position, 0) / sx : null,
        y: sy > 0 ? live.filter((l) => l.dir === "x").reduce((s, l) => s + l.stiffness * l.position, 0) / sy : null,
      };
    }
  }

  // Each direction's diaphragm as a beam across its lines: the chord force, and the unit shear at each line.
  const spans: DiaphragmSpan[] = [];
  const unitShear = new Map<string, number>();
  const extents = new Map<string, readonly (readonly [number, number])[]>();
  const sections: DiaphragmSection[] = [];
  for (const dir of ["x", "y"] as const) {
    const own = input.lines.filter((l) => l.dir === dir);
    for (const l of own) {
      const ext = extentAlong(input.shape, dir, l.position);
      extents.set(l.id, ext);
      const depth = ext.reduce((s, [a, b]) => s + (b - a), 0);
      unitShear.set(l.id, depth > 0 ? Math.abs(forces.get(l.id) ?? 0) / depth : 0);
    }
    const sup = supportsOf(input.lines, dir);
    if (!sup.length || refused.has(dir)) continue;
    const pts = input.points.filter((p) => p.dir === dir);
    const [lo, hi] = perpRange(input.shape, dir);
    const actionsAt = sectionActions(input, forces, dir);
    const depthAt = (s: number) => extentAlong(input.shape, dir, s).reduce((t, [a, b]) => t + (b - a), 0);
    // Where the chord force can peak: at a support or a point load (the moment's kinks), either side of a change in
    // the diaphragm's depth (an outline or hole vertex), and where the shear is zero (found by sampling, then refined).
    const kinks = [...sup.map((x) => x.position), ...pts.map((p) => p.position), ...[input.shape.outline, ...input.shape.holes].flatMap((poly) => poly.map((v) => perpOf(dir, v)))];
    const section = unresolved.some((u) => u.dir === dir) ? null : worstSection(input, forces, dir, kinks);
    if (section) sections.push(section);
    const bounds = [lo, ...sup.map((x) => x.position), hi].filter((v, i, a) => i === 0 || v > (a[i - 1] as number) + 1);
    for (let i = 0; i + 1 < bounds.length; i++) {
      const c0 = bounds[i] as number;
      const c1 = bounds[i + 1] as number;
      const inside = (v: number) => Math.min(c1 - STATION_STEP_MM, Math.max(c0 + STATION_STEP_MM, v));
      const stations = new Set<number>([inside(c0), inside(c1)]);
      for (const k of kinks) if (k > c0 - STATION_STEP_MM && k < c1 + STATION_STEP_MM) { stations.add(inside(k - STATION_STEP_MM)); stations.add(inside(k)); stations.add(inside(k + STATION_STEP_MM)); }
      for (let k = 1; k < SLICES; k++) stations.add(c0 + ((c1 - c0) * k) / SLICES);
      let peak = { m: 0, at: c0 };
      let gov = { chord: 0, m: 0, at: c0, depth: 0 };
      const visit = (st: number) => {
        const { moment: m, axial } = actionsAt(st);
        if (Math.abs(m) > Math.abs(peak.m)) peak = { m, at: st };
        const depth = depthAt(st);
        const chord = depth > 1 ? Math.abs(m) / depth + Math.abs(axial) / 2 : 0;
        if (chord > gov.chord) gov = { chord, m, at: st, depth };
      };
      for (const st of stations) visit(st);
      // Refine the sampled peak: the moment between kinks is smooth, so golden-section on the bracket around it.
      const h = (c1 - c0) / SLICES;
      let a = Math.max(c0, peak.at - h);
      let b = Math.min(c1, peak.at + h);
      for (let it = 0; it < 40 && b - a > 0.01; it++) {
        const x1 = b - 0.618034 * (b - a);
        const x2 = a + 0.618034 * (b - a);
        if (Math.abs(actionsAt(x1).moment) >= Math.abs(actionsAt(x2).moment)) b = x2;
        else a = x1;
      }
      visit((a + b) / 2);
      if (Math.abs(peak.m) < 1 && gov.chord < 1e-6) continue;
      const from = sup.find((x) => Math.abs(x.position - c0) < 1)?.lines.map((l) => l.id).join("/") ?? null;
      const to = sup.find((x) => Math.abs(x.position - c1) < 1)?.lines.map((l) => l.id).join("/") ?? null;
      const depth = gov.chord > 0 ? gov.depth : depthAt(peak.at);
      spans.push({
        dir, from, to, c0, c1,
        moment: Math.abs(gov.chord > 0 ? gov.m : peak.m), at: gov.chord > 0 ? gov.at : peak.at, depth,
        chord: gov.chord > 0 ? gov.chord : Infinity,
        peakMoment: Math.abs(peak.m), peakAt: peak.at,
      });
    }
  }

  const resisted = { x: 0, y: 0, moment: 0 };
  for (const l of input.lines) {
    const f = forces.get(l.id) ?? 0;
    resisted[l.dir] += f;
    resisted.moment += moment0(l.dir, f, l.position, l.dir === "x" ? whole.cy : whole.cx);
  }
  return { lineForces: forces, unitShear, extents, spans, sections, unresolved, applied, resisted, rigidity, findings };
}

/**
 * The diaphragm's moment diagram in one direction, as a beam across that direction's lines: at s, the moment of
 * everything below s (the stated force over the area there, the point loads it takes, less the lines' forces), N·mm.
 * With the line forces of a balanced solve it is zero at both free edges and at each outer line with nothing past it.
 *
 * In a rigid diaphragm the lines across also hold part of the turning, and accidental torsion is part of the load. Each
 * cross force is spread evenly over the diaphragm's extent along it, and accidental torsion is the stated force moved
 * off centre: a load per area that grows from one edge to the other. Without them the diagram doesn't close.
 */
export function diaphragmMoment(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection): (s: number) => number {
  const actionsAt = sectionActions(input, lineForces, dir);
  return (s) => actionsAt(s).moment;
}

function sectionActions(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection) {
  const whole = shapeArea(input.shape);
  const uniform = input.stated?.dir === dir && whole.area > 0 ? input.stated.force / whole.area : 0;
  const sup = supportsOf(input.lines, dir);
  const [lo] = perpRange(input.shape, dir);
  const first = sup[0]?.position ?? 0;
  const last = sup[sup.length - 1]?.position ?? 0;
  // The rigid solve takes every point. Only the flexible solve refuses loads beyond the outer lines' slack.
  const pts = input.points.filter((p) => p.dir === dir && (input.distribution === "rigid" || (p.position >= first - OUTER_SLACK_MM && p.position <= last + OUTER_SLACK_MM)));
  const reactions = sup.map((x) => ({ at: x.position, f: x.lines.reduce((t, l) => t + (lineForces.get(l.id) ?? 0), 0) }));
  const cross = crossForces(input, lineForces, dir);
  const lean = leaning(input, dir);
  const other = otherDirection(dir);
  const across = input.distribution === "rigid" && input.stated?.dir === other && whole.area > 0 ? input.stated.force / whole.area : 0;
  const crossLean = leaning(input, other);
  return (s: number) => {
    const below = uniform !== 0 || lean ? bandArea(input.shape, dir, lo - 1, s) : { area: 0, at: s };
    let m = uniform * below.area * (s - below.at);
    for (const p of pts) if (p.position < s) m += p.force * (s - p.position);
    for (const r of reactions) if (r.at < s) m -= r.f * (s - r.at);
    let axial = 0;
    if (cross.length || across || crossLean) {
      const ext = extentAlong(input.shape, dir, s);
      const mid = ((ext[0]?.[0] ?? 0) + (ext[ext.length - 1]?.[1] ?? 0)) / 2;
      for (const c of cross) {
        const f = c.f * shareBelow(c.extent, s);
        axial += f;
        m += f * (c.at - mid);
      }
      // An orthogonal cut sees the applied floor pressure as well as the wall reactions.
      // Integrate over the same clipped area, using lever arms along the cut.
      if (across || crossLean) {
        const band = bandArea(input.shape, dir, lo - 1, s, other);
        const f = across * band.area;
        axial += f;
        m += f * (band.at - mid);
        if (crossLean) {
          const { slope, centre } = crossLean;
          const added = slope * band.area * (band.at - centre);
          axial += added;
          m += slope * bandSecondMoment(input.shape, dir, lo - 1, s, centre, other) + added * (centre - mid);
        }
      }
    }
    if (lean) {
      // The load a(u) = slope x (u - centre) per area below s, each part times its distance to s.
      m += lean.slope * ((s - lean.centre) * below.area * (below.at - lean.centre) - bandSecondMoment(input.shape, dir, lo - 1, s, lean.centre));
    }
    return { moment: m, axial };
  };
}

/** The loads and line forces across `dir`, in a rigid diaphragm: loads as they act, lines pushing back. */
function crossForces(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection): readonly { readonly at: number; readonly f: number; readonly extent: readonly (readonly [number, number])[] }[] {
  if (input.distribution !== "rigid") return [];
  const other = otherDirection(dir);
  return [
    ...input.points.filter((p) => p.dir === other).map((p) => ({ at: p.position, f: p.force })),
    ...input.lines.filter((l) => l.dir === other).map((l) => ({ at: l.position, f: -(lineForces.get(l.id) ?? 0) })),
  ].filter((c) => c.f !== 0).map((c) => ({ ...c, extent: extentAlong(input.shape, other, c.at) }));
}

/** The part of an extent before a position. */
function shareBelow(extent: readonly (readonly [number, number])[], s: number): number {
  const len = extent.reduce((t, [a, b]) => t + b - a, 0);
  return len > 0 ? extent.reduce((t, [a, b]) => t + Math.min(Math.max(s, a), b) - a, 0) / len : 0;
}

/** Accidental torsion as a load per area, growing with the distance from the centroid; it adds no net force. */
function leaning(input: StoryCaseInput, dir: LateralDirection): { readonly slope: number; readonly centre: number } | null {
  if (input.distribution !== "rigid" || input.accidentalMoment === 0 || input.stated?.dir !== dir) return null;
  const whole = shapeArea(input.shape);
  const centre = dir === "x" ? whole.cy : whole.cx;
  const [lo, hi] = perpRange(input.shape, dir);
  const second = bandSecondMoment(input.shape, dir, lo - 1, hi + 1, centre);
  return second > 0 ? { slope: ((dir === "x" ? -1 : 1) * input.accidentalMoment) / second, centre } : null;
}

/** The diaphragm's shear in one direction: at s, the loads below s less the lines' forces there, N. */
export function diaphragmShearAt(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection): (s: number) => number {
  const whole = shapeArea(input.shape);
  const uniform = input.stated?.dir === dir && whole.area > 0 ? input.stated.force / whole.area : 0;
  const [lo] = perpRange(input.shape, dir);
  const acts = [...input.points.filter((p) => p.dir === dir).map((p) => ({ at: p.position, f: p.force })), ...input.lines.filter((l) => l.dir === dir).map((l) => ({ at: l.position, f: -(lineForces.get(l.id) ?? 0) }))];
  const lean = leaning(input, dir);
  return (s) => {
    const under = uniform !== 0 || lean ? bandArea(input.shape, dir, lo - 1, s) : { area: 0, at: s };
    return uniform * under.area + (lean ? lean.slope * under.area * (under.at - lean.centre) : 0) + acts.reduce((t, a) => (a.at < s ? t + a.f : t), 0);
  };
}

/** The section where shear over depth is greatest, away from openings: at the kinks, either side of each, and between. */
function worstSection(input: StoryCaseInput, lineForces: ReadonlyMap<string, number>, dir: LateralDirection, kinks: readonly number[]): DiaphragmSection | null {
  const shear = diaphragmShearAt(input, lineForces, dir);
  const [lo, hi] = perpRange(input.shape, dir);
  const holes = input.shape.holes.map((h) => h.map((p) => perpOf(dir, p))).map((v) => [Math.min(...v), Math.max(...v)] as const);
  const stations = [...kinks.flatMap((k) => [k - STATION_STEP_MM, k + STATION_STEP_MM]), ...Array.from({ length: SLICES - 1 }, (_, k) => lo + ((hi - lo) * (k + 1)) / SLICES)]
    .filter((s) => s > lo && s < hi && !holes.some(([a, b]) => s > a && s < b));
  let best: DiaphragmSection | null = null;
  for (const at of stations) {
    const depth = extentAlong(input.shape, dir, at).reduce((t, [a, b]) => t + (b - a), 0);
    const v = Math.abs(shear(at));
    if (depth > 1 && v > 1e-6 && v / depth > (best?.unitShear ?? 0)) best = { dir, unitShear: v / depth, shear: v, depth, at };
  }
  return best;
}

/**
 * A collector along a line: the diaphragm hands the line's force in evenly over its extent along it, and the line's
 * segments take it out over their lengths (each by its share). The force in the collector is the difference so far;
 * its greatest magnitude, and where, is the collector's demand. Where the diaphragm crosses the
 * line in more than one piece (a notch or a hole across it), the force comes in along the pieces and the collector
 * carries it across the gap as one strut: the caller says so. Null where the diaphragm does not cross the line.
 */
export function collectorAlong(
  lineForce: number,
  extent: readonly (readonly [number, number])[],
  segments: readonly { readonly t0: number; readonly t1: number; readonly share: number }[],
): { readonly force: number; readonly at: number } | null {
  const e0 = extent[0]?.[0] ?? 0;
  const len = extent.reduce((t, [a, b]) => t + b - a, 0);
  if (len <= 0) return null;
  const stations = [...new Set([...extent.flat(), ...segments.flatMap((s) => [s.t0, s.t1])])].sort((a, b) => a - b);
  let best = { force: 0, at: e0 };
  for (const t of stations) {
    const into = (lineForce * extent.reduce((s, [a, b]) => s + Math.min(Math.max(t, a), b) - a, 0)) / len;
    let taken = 0;
    for (const s of segments) {
      const w = s.t1 - s.t0;
      if (w <= 0) continue;
      taken += lineForce * s.share * Math.max(0, Math.min(t, s.t1) - s.t0) / w;
    }
    const f = into - taken;
    if (Math.abs(f) > Math.abs(best.force)) best = { force: f, at: t };
  }
  return { force: Math.abs(best.force), at: best.at };
}
