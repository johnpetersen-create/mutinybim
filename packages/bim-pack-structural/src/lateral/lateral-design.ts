// SPDX-License-Identifier: Apache-2.0
import { segmentDeflection } from "./lateral-stories";
import { LB_N, PLF_N_PER_MM } from "./lateral-demand";
import { notRectangular, type LateralDirection } from "./lateral-geometry";
import type { CapacityCheck, ForceKind, LateralFinding, LateralLine, LateralSegment, LateralSystemRead } from "./lateral-from-model";
import type { LateralDiaphragmSpec, LateralSettings, LateralWallType } from "./lateral-settings";
import { anchorConditions, conditionsRefusal, diaphragmAspectLimit, diaphragmCapacity, diaphragmConditions, diaphragmDeflection, SDPWS_PERFORATED, tabulatedNominal, wallAdjustments, wallCapacity, wallConditions, type SdpwsDiaphragm } from "./sdpws";

/**
 * The SDPWS part of a lateral system's read: how a line's force is shared by
 * its wood structural panel walls, and each wall's and diaphragm's capacity,
 * conditions, aspect ratio, deflection and drift. The demands are the
 * system's own (statics on the stated forces); the rules are `sdpws.ts`.
 */

const FT = 304.8;
/** Past an outer line by up to this is the wall's own thickness and the edge of the panel, not a cantilever. */
const EDGE_MM = FT;

/** Each segment's share of its line's force (adding to 1 over the counted ones). */
export function lineShares(line: Pick<LateralLine, "segments" | "countedLengthMm">, typeOf: (id: string) => LateralWallType | undefined, sdpwsOk: boolean): ReadonlyMap<string, number> {
  const counted = line.segments.filter((s) => s.counted);
  const byLength = new Map(counted.map((s) => [s.id, s.effectiveMm / (line.countedLengthMm || 1)]));
  // That exception is for wood structural panels: like gypsum walls are shared by length, and unlike ones are refused.
  if (!sdpwsOk || !counted.length || !counted.every((s) => { const w = typeOf(s.typeId)?.sdpws; return w && !w.gypsum; })) return byLength;
  // §4.3.5.5.1 exception 1: in proportion to capacity, a wall over 2:1 reduced by 2b/h.
  const weights = counted.map((s) => {
    const wall = typeOf(s.typeId)?.sdpws;
    const adj = wall ? wallAdjustments(wall, s.whole ? 1 : s.aspect, counted.length > 1, { whole: !!s.whole }) : null;
    return adj?.ok ? adj.nominal * s.effectiveMm : null;
  });
  if (weights.some((w) => w === null)) return byLength;
  const total = weights.reduce<number>((t, w) => t + (w ?? 0), 0);
  return new Map(counted.map((s, i) => [s.id, (weights[i] ?? 0) / total]));
}

export interface SegmentDeflection {
  readonly segmentId: string;
  readonly kind: ForceKind;
  /** Inches at the system's basis, by term of Eq. 4.3-1. */
  readonly bending: number;
  readonly shear: number;
  readonly slip: number;
  readonly total: number;
}
export interface DiaphragmDeflectionRead extends Omit<SegmentDeflection, "segmentId"> { readonly diaphragmId: string; readonly dir: LateralDirection; readonly spanFt: number; readonly widthFt: number }

export interface SdpwsDesign {
  readonly capacity: readonly CapacityCheck[];
  readonly findings: readonly LateralFinding[];
  readonly deflections: readonly SegmentDeflection[];
  readonly diaphragmDeflections: readonly DiaphragmDeflectionRead[];
}

export const usesSdpws = (s: Pick<LateralSettings, "wallTypes" | "diaphragms">): boolean =>
  Object.values(s.wallTypes).some((t) => t.sdpws) || s.diaphragms.some((d) => d.sdpws);

/** A sloped chord's length over its plan: 1/cosθ. */
const climb = (slope: number) => Math.hypot(1, slope);
const wholeText = (s: LateralSegment): string => (s.whole?.method === "perforated" ? `; perforated wall, demand V/(Co ${s.whole.co.toFixed(2)} x sum of b ${(s.whole.sumBMm / FT).toFixed(2)} ft) (Eq. 4.3-9)` : s.whole ? `; force transfer around openings, demand at ${s.whole.governs}` : "");
const most = (xs: readonly number[]) => xs.reduce((m, x) => Math.max(m, x), 0);

export function sdpwsDesign(input: Pick<LateralSystemRead, "id" | "settings" | "cases" | "diaphragms" | "lines" | "segments" | "demands" | "lineResults" | "spans" | "sections" | "openings"> & {
  /** Null when comparing is allowed; else why every check here is refused. */
  readonly refusal: string | null;
  /** The same for the checks SDPWS makes, when its Code of Record is not confirmed for an implemented edition. */
  readonly sdpwsRefusal: string | null;
}): SdpwsDesign {
  const { settings, cases, demands, lines } = input;
  const capacity: CapacityCheck[] = [];
  const findings: LateralFinding[] = [];
  const deflections: SegmentDeflection[] = [];
  const diaphragmDeflections: DiaphragmDeflectionRead[] = [];
  const basis = settings.basis?.basis;
  const refused = input.refusal !== null || !basis;
  const kindOf = (caseId: string) => cases.find((c) => c.id === caseId)?.kind;
  const push = (c: Omit<CapacityCheck, "ratio" | "status">, why?: string) => {
    const byStandard = c.what !== "chord" && c.what !== "collector" && c.what !== "opening_tie";
    const status = refused || why || (byStandard && input.sdpwsRefusal !== null) ? "refused" : c.capacity === null ? "not_stated" : c.demand <= c.capacity * (1 + 1e-9) ? "ok" : "over";
    capacity.push({ ...c, capacity: status === "refused" ? null : c.capacity, ratio: status === "ok" || status === "over" ? c.demand / (c.capacity as number) : null, status, how: why ?? c.how });
  };
  const seen = new Set<string>();
  const find = (f: LateralFinding) => { const k = `${f.code}|${f.message}`; if (!seen.has(k)) { seen.add(k); findings.push(f); } };

  const wallOf = (s: LateralSegment) => settings.wallTypes[s.typeId]?.sdpws;
  for (const l of lines) {
    const counted = l.segments.filter((s) => s.counted);
    const some = counted.some(wallOf);
    const mixed = some && !counted.every(wallOf);
    if (mixed) find({ code: "sdpws-mixed-line", severity: "error", ids: [input.id, ...l.walls], message: `Line ${l.id} mixes SDPWS walls with walls of a stated allowable: SDPWS 4.3.5.5 shares a line's force only among walls of the same sheathing material. Its walls are not checked.` });
    // §4.3.5.5.1's exceptions are not for gypsum board: only walls that are alike deflect alike.
    const gypsum = counted.filter((s) => wallOf(s)?.gypsum);
    const unlike = gypsum.length > 0 && counted.some((s) => s.typeId !== counted[0]?.typeId || Math.abs(s.lengthMm - (counted[0]?.lengthMm ?? 0)) > 25.4 || Math.abs(s.heightMm - (counted[0]?.heightMm ?? 0)) > 25.4);
    if (unlike) find({ code: "sdpws-gypsum-shares", severity: "error", ids: [input.id, ...l.walls], message: `Line ${l.id} has a gypsum board wall and a wall unlike it: they share its force by equal deflection (SDPWS 4.3.5.5.1), which is not worked out, and different materials may not share a line (4.3.5.5). Its walls are not checked. Make them alike, or give each a line of its own.` });
    // §4.3.3.4 takes the sharing exceptions of 4.3.5.5.1 away from perforated walls, and nothing says how a force transfer wall shares.
    const whole = counted.find((s) => s.whole);
    const crowded = whole !== undefined && counted.length > 1;
    if (crowded) find({ code: "sdpws-whole-shares", severity: "error", ids: [input.id, ...l.walls], message: `Line ${l.id} has a ${whole.whole?.method === "ftao" ? "force transfer" : "perforated"} wall and another wall: they share its force only by equal deflection (SDPWS 4.3.5.5.1, 4.3.3.4), which is not worked out. Its walls are not checked. Put the wall on a line of its own.` });
    for (const s of counted) {
      const w = wallOf(s);
      if (!w) continue;
      const type = `type ${s.typeId}`;
      const kinds = (["wind", "seismic"] as const).filter((k) => demands.some((d) => d.segmentId === s.id && kindOf(d.caseId) === k));
      const conditions = wallConditions(w, { heightFt: s.heightMm / FT, sdc: settings.options.seismicDesignCategory?.sdc ?? null });
      const unfit = conditionsRefusal(conditions);
      for (const c of conditions) {
        find({ code: `sdpws-${c.code}`, severity: c.severity, ids: [input.id, s.wallId], message: `Shear wall ${type}: ${c.message} (SDPWS ${c.section}).` });
      }
      // §4.3.6.4.3, where the wall stands on its foundation.
      if (s.base.some((x) => x.on.kind === "foundation")) {
        const bolts = settings.wallTypes[s.typeId]?.anchorBolts;
        if (!bolts) find({ code: "sdpws-anchor-washer", severity: "info", ids: [input.id, s.wallId], message: `Shear wall ${type}: state anchorBolts to check their washers (SDPWS 4.3.6.4.3).` });
        else for (const c of anchorConditions(bolts, w, { aspect: s.aspect, segmented: !s.whole })) find({ code: `sdpws-${c.code}`, severity: c.severity, ids: [input.id, s.wallId], message: `Shear wall ${type}: ${c.message} (SDPWS ${c.section}).` });
      }
      for (const kind of kinds) {
        const v = most(demands.filter((d) => d.segmentId === s.id && kindOf(d.caseId) === kind).map((d) => d.unitShear)) / PLF_N_PER_MM;
        const cap = wallCapacity(w, { basis: basis ?? "asd", kind, aspect: s.whole ? 1 : s.aspect, sharesLine: counted.length > 1, whole: !!s.whole, sdc: settings.options.seismicDesignCategory?.sdc ?? null });
        const vn = tabulatedNominal(w, kind);
        const high = s.whole?.method === "perforated" && vn > SDPWS_PERFORATED.maxNominalPlf ? `vn of ${Math.round(vn)} plf is over the ${SDPWS_PERFORATED.maxNominalPlf} plf a perforated wall may use (SDPWS 4.3.2.3(4))` : null;
        const why = unlike ? "its line shares its force between a gypsum board wall and one unlike it" : mixed ? "its line mixes SDPWS walls with walls of a stated allowable" : crowded ? "its line shares its force between a wall with openings taken whole and another" : high ?? (cap.ok ? unfit ?? undefined : cap.why);
        if (high) find({ code: "sdpws-perforated-vn", severity: "error", ids: [input.id, s.wallId], message: `Shear wall ${type}: ${high}.` });
        if (!cap.ok) find({ code: "sdpws-incomplete", severity: "error", ids: [input.id, s.wallId], message: `Shear wall ${type} is not checked: ${cap.why}.` });
        push({ what: "unit_shear", subject: s.id, elementId: s.wallId, kind, demand: v, capacity: cap.ok ? cap.plf : null, unit: "plf", source: `SDPWS-2021; vn: ${w.nominal.source}${w.otherFace ? `; other face: ${w.otherFace.nominal.source}` : ""}`, how: cap.ok ? `${cap.how}${wholeText(s)}` : null }, why);
        if (s.whole) wholeChecks(s, kind, v, why);

        // Deflection (Eq. 4.3-1) and drift.
        const limit = settings.options.drift?.[kind];
        // Ga is the table's too: an assembly that isn't the table's has no deflection from it.
        if (why) {
          if (limit) push({ what: "drift", subject: s.id, elementId: s.wallId, kind, demand: 0, capacity: null, unit: "in", source: limit.source, how: null }, why);
          continue;
        }
        const d = segmentDeflection(s, w, v);
        if (d.ok) deflections.push({ segmentId: s.id, kind, bending: d.bending, shear: d.shear, slip: d.slip, total: d.total });
        if (!limit) {
          if (d.ok) find({ code: "drift-unstated", severity: "info", ids: [input.id], message: `No ${kind} drift limit is stated: the shear walls' deflections are reported and not compared.` });
          continue;
        }
        const heightIn = s.heightMm / 25.4;
        const seismic = kind === "seismic" ? settings.options.drift?.seismic : undefined;
        const amplify = seismic ? seismic.cd / seismic.ie : 1;
        const missing = d.ok ? undefined : `its deflection needs ${d.missing.join(", ")}`;
        const asd = seismic && basis === "asd" ? "seismic drift is worked out from strength-level forces (ASCE 7 12.8.6), and this system's are ASD" : undefined;
        if (missing) find({ code: "deflection-incomplete", severity: "warning", ids: [input.id, s.wallId], message: `Shear wall ${type}: drift is not checked, since ${missing} (SDPWS Eq. 4.3-1).` });
        else if (asd) find({ code: "drift-basis", severity: "warning", ids: [input.id], message: `Drift is not checked for seismic: ${asd}.` });
        push({ what: "drift", subject: s.id, elementId: s.wallId, kind, demand: d.ok ? d.total * amplify : 0, capacity: limit.maxRatio * heightIn, unit: "in", source: limit.source, how: d.ok ? `${s.whole?.method === "ftao" ? "APA T555, the average of each pier's Eq. 4.3-1 pushed each way" : "Eq. 4.3-1"}: bending ${d.bending.toFixed(3)} + shear ${d.shear.toFixed(3)} + anchorage ${d.slip.toFixed(3)} in${seismic ? `, x Cd ${seismic.cd} / Ie ${seismic.ie}` : ""}` : null }, missing ?? asd);
      }
    }
  }

  /** What a wall taken whole needs besides its sheathing: a perforated wall's plate anchorage, a force transfer wall's straps. */
  function wholeChecks(s: LateralSegment, kind: ForceKind, v: number, why: string | undefined): void {
    const t = settings.wallTypes[s.typeId];
    const at = { subject: s.id, elementId: s.wallId, kind };
    if (s.whole?.method === "perforated") {
      push({ ...at, what: "plate_uplift", demand: v, capacity: t?.plateUplift?.plf ?? null, unit: "plf", source: t?.plateUplift?.source ?? null, how: "uniform uplift along the bottom plate at full-height sheathing, equal to the greatest unit shear (SDPWS 4.3.6.4.2.1)" }, why);
      find({ code: "perforated-posts", severity: "info", ids: [input.id, s.wallId], message: `Perforated wall ${s.id}: each end of every full-height segment in it needs a post for its chord compression (SDPWS 4.3.6.1.3), not only the two ends of the wall. No dead load is counted against its uplift.` });
    } else if (s.whole) {
      const force = most(demands.filter((d) => d.segmentId === s.id && kindOf(d.caseId) === kind).map((d) => d.shear)) / LB_N;
      push({ ...at, what: "opening_strap", demand: force * s.whole.strapMost, capacity: t?.openingStrap?.lb ?? null, unit: "lb", source: t?.openingStrap?.source ?? null, how: "greatest force at an opening's corners, Diekmann's method (APA T555); carry the strap and blocking into the piers far enough to develop it (SDPWS 4.3.2)" }, why);
    }
  }

  for (const d of settings.diaphragms) diaphragm(d);
  function diaphragm(d: LateralDiaphragmSpec): void {
    const spec = d.sdpws;
    const own = lines.filter((l) => l.diaphragmId === d.id);
    const slope = input.diaphragms.find((x) => x.id === d.id)?.chordSlope;
    if (slope && input.spans.some((s) => s.diaphragmId === d.id && slope[s.dir] > 0)) find({ code: "chord-sloped", severity: "warning", ids: [input.id, d.id], message: `Roof diaphragm ${d.id} has sloped edge chords (up to ${(12 * Math.max(slope.x, slope.y)).toFixed(1)} in 12): their axial force is the plan chord force over the slope's cosine, and its vertical part, up to ${Math.round(most(input.spans.filter((s) => s.diaphragmId === d.id).map((s) => s.chord * slope[s.dir])) / LB_N)} lb, acts where the chord's slope changes and at its ends. Add it to the member and its connections there.` });
    // The stated chord and collector capacities stand on their own: SDPWS 4.1.9 asks for boundary elements, not their size.
    for (const [what, stated] of [["chord", d.chordCapacity], ["collector", d.collectorCapacity]] as const) {
      if (!stated) continue;
      for (const kind of ["wind", "seismic"] as const) {
        const forces = what === "chord"
          ? input.spans.filter((s) => s.diaphragmId === d.id && kindOf(s.caseId) === kind).map((s) => s.chord * climb(slope?.[s.dir] ?? 0))
          : input.lineResults.filter((r) => own.some((l) => l.id === r.lineId) && kindOf(r.caseId) === kind).flatMap((r) => (r.collector ? [r.collector.force] : []));
        if (forces.length) push({ what, subject: d.id, elementId: d.id, kind, demand: most(forces) / LB_N, capacity: stated.lb, unit: "lb", source: stated.source, how: what === "chord" && slope ? `along the slope: the plan chord force x ${most((["x", "y"] as const).map((k) => climb(slope[k]))).toFixed(3)} at most (1/cos of the edge's slope)` : null });
      }
    }
    for (const kind of ["wind", "seismic"] as const) {
      const beside = input.openings.filter((o) => o.diaphragmId === d.id && kindOf(o.caseId) === kind);
      for (const n of new Set(beside.map((o) => o.opening))) push({ what: "opening_tie", subject: `${d.id} opening ${n}`, elementId: d.id, kind, demand: most(beside.filter((o) => o.opening === n).map((o) => o.tie)) / LB_N, capacity: d.openingTie?.lb ?? null, unit: "lb", source: d.openingTie?.source ?? null, how: "along the opening's edge at a corner, by statics: the unit shear beside it over half its length. Carry the strap and blocking on past the corner to develop it" });
    }
    if (!spec) return;
    const read = input.diaphragms.find((x) => x.id === d.id);
    if (!read) return;
    const conditions = { x: diaphragmConditions(spec, "x"), y: diaphragmConditions(spec, "y") };
    const loaded = (["x", "y"] as const).filter((dir) => input.lineResults.some((r) => own.some((l) => l.id === r.lineId && l.dir === dir)));
    for (const c of (loaded.length ? loaded : (["x", "y"] as const)).flatMap((dir) => conditions[dir])) find({ code: `sdpws-${c.code}`, severity: c.severity, ids: [input.id, d.id], message: `Diaphragm ${d.id}: ${c.message} (SDPWS ${c.section}).` });
    for (const dir of ["x", "y"] as const) {
      const unfit = conditionsRefusal(conditions[dir]);
      for (const kind of ["wind", "seismic"] as const) {
        const rs = input.lineResults.filter((r) => own.some((l) => l.id === r.lineId && l.dir === dir) && kindOf(r.caseId) === kind && cases.find((c) => c.id === r.caseId)?.dir === dir);
        if (!rs.length) continue;
        const v = most([...rs.map((r) => r.diaphragmShear), ...input.sections.filter((s) => s.diaphragmId === d.id && s.dir === dir && kindOf(s.caseId) === kind).map((s) => s.unitShear)]) / PLF_N_PER_MM;
        const cap = diaphragmCapacity(spec, { basis: basis ?? "asd", kind, dir });
        if (!cap.ok) find({ code: "sdpws-incomplete", severity: "warning", ids: [input.id, d.id], message: `Diaphragm ${d.id} is not checked for load in ${dir}: ${cap.why}.` });
        push({ what: "diaphragm", subject: `${d.id} (${dir})`, elementId: d.id, kind, demand: v, capacity: cap.ok ? cap.plf : null, unit: "plf", source: `SDPWS-2021; vn: ${spec.nominal[dir]?.source ?? "not stated"}`, how: cap.ok ? cap.how : null }, cap.ok ? unfit ?? undefined : cap.why);
        const beside = input.openings.filter((o) => o.diaphragmId === d.id && o.dir === dir && kindOf(o.caseId) === kind);
        for (const n of new Set(beside.map((o) => o.opening))) push({ what: "diaphragm_opening", subject: `${d.id} opening ${n} (${dir})`, elementId: d.id, kind, demand: most(beside.filter((o) => o.opening === n).map((o) => o.shear)) / PLF_N_PER_MM, capacity: cap.ok ? cap.plf : null, unit: "plf", source: `SDPWS-2021; vn: ${spec.nominal[dir]?.source ?? "not stated"}`, how: cap.ok ? `the shear on the sheathing left beside the opening, by statics; ${cap.how}` : null }, cap.ok ? unfit ?? undefined : cap.why);
        if (!unfit) deflect(d, spec, dir, kind, v);
        else if (spec.maxDeflection) push({ what: "diaphragm_deflection", subject: `${d.id} (${dir})`, elementId: d.id, kind, demand: 0, capacity: null, unit: "in", source: spec.maxDeflection.source, how: null }, unfit);
      }
      // Table 4.2.2: length over width, span by span.
      const spans = input.spans.filter((s) => s.diaphragmId === d.id && s.dir === dir && s.from !== null && s.to !== null && s.depth > 0);
      for (const s of spans.filter((x, i, all) => all.findIndex((y) => y.c0 === x.c0 && y.c1 === x.c1) === i)) {
        const limit = diaphragmAspectLimit(spec.blocked);
        push({ what: "diaphragm_aspect", subject: `${d.id} (${s.from} to ${s.to})`, elementId: d.id, kind: "any", demand: (s.c1 - s.c0) / s.depth, capacity: limit, unit: "ratio", source: "SDPWS-2021 Table 4.2.2", how: `${spec.blocked ? "blocked" : "unblocked"} wood structural panel, L/W at most ${limit}` });
      }
    }
  }

  function deflect(d: LateralDiaphragmSpec, spec: SdpwsDiaphragm, dir: LateralDirection, kind: ForceKind, vPlf: number): void {
    const read = input.diaphragms.find((x) => x.id === d.id);
    // The same span turns up once in every case.
    const all = input.spans.filter((s) => s.diaphragmId === d.id && s.dir === dir && kindOf(s.caseId) === kind && s.c1 - s.c0 > EDGE_MM).filter((s, i, xs) => xs.findIndex((x) => Math.abs(x.c0 - s.c0) < 1 && Math.abs(x.c1 - s.c1) < 1) === i);
    const s = all[0];
    // Eq. 4.2-1 is a uniformly loaded simple span of one width (SDPWS Table 4.2.3). The story force is spread over the
    // diaphragm's area, so it is uniform along the span only where the depth is constant: a rectangle square to the load.
    const shape = read ? notRectangular(read.shape) : "its plan can't be read";
    const loadedAbove = s ? lines.some((l) => l.dir === dir && l.segments.some((x) => x.base.some((b) => b.on.kind === "diaphragm" && b.on.id === d.id))) : false;
    const why = d.distribution === "rigid" ? "it is a rigid diaphragm" : shape ? shape : !s || all.length !== 1 || s.from === null || s.to === null ? "it is not one simple span between two lines" : loadedAbove ? "a shear wall line above loads it" : null;
    let result: ReturnType<typeof diaphragmDeflection> | null = null;
    if (!why && s) {
      result = diaphragmDeflection(spec, { dir, vPlf, lFt: (s.c1 - s.c0) / FT, wFt: s.depth / FT });
      if (result.ok) diaphragmDeflections.push({ diaphragmId: d.id, dir, kind, spanFt: (s.c1 - s.c0) / FT, widthFt: s.depth / FT, bending: result.bending, shear: result.shear, slip: result.slip, total: result.total });
    }
    if (!spec.maxDeflection) {
      if (why) find({ code: "deflection-incomplete", severity: "info", ids: [input.id, d.id], message: `Diaphragm ${d.id}: deflection for load in ${dir} is not worked out, since Eq. 4.2-1 does not cover it: ${why}.` });
      return;
    }
    const refusal = why ? `Eq. 4.2-1 does not cover it: ${why}` : result && !result.ok ? `its deflection needs ${result.missing.join(", ")}` : undefined;
    if (refusal) find({ code: "deflection-incomplete", severity: "warning", ids: [input.id, d.id], message: `Diaphragm ${d.id}: deflection for load in ${dir} is not checked, since ${refusal}.` });
    push({ what: "diaphragm_deflection", subject: `${d.id} (${dir})`, elementId: d.id, kind, demand: result?.ok ? result.total : 0, capacity: spec.maxDeflection.in, unit: "in", source: spec.maxDeflection.source, how: result?.ok ? `Eq. 4.2-1: bending ${result.bending.toFixed(3)} + shear ${result.shear.toFixed(3)} + chord splices ${result.slip.toFixed(3)} in` : null }, refusal);
  }
  return { capacity, findings, deflections, diaphragmDeflections };
}
