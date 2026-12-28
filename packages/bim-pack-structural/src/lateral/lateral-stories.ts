// SPDX-License-Identifier: Apache-2.0
import { LB_N, PLF_N_PER_MM } from "./lateral-demand";
import { alongOf, notRectangular, type LateralDirection } from "./lateral-geometry";
import type { CapacityCheck, ForceKind, LateralDiaphragm, LateralFinding, LateralLine, LateralSegment, LateralSystemRead } from "./lateral-from-model";
import { distributionIn } from "./lateral-settings";
import { cantileverDeflection, conditionsRefusal, diaphragmConditions, diaphragmDeflection, ftaoDeflection, OPEN_FRONT_EXEMPT_FT, wallCapacity, wallConditions, wallDeflection } from "./sdpws";

/**
 * What a lateral system's stories are held to beyond wall by wall: SDPWS-2021
 * 4.1.8 (a story no weaker than the one above), 4.2.5 (torsional
 * irregularity), 4.2.6 (open fronts) and each story's drift with its walls'
 * and its diaphragm's deflection together.
 *
 * Drift, one story at a time, from the walls' own deflections (Eq. 4.3-1):
 *
 * - rigid: the diaphragm moves as one body, so its two edges are the outer
 *   lines' deflections carried on in a straight line. Past an outer line the
 *   cantilever's own deflection (Eq. 4.2-2) is added.
 * - flexible: the greater of the two lines' deflections and Eq. 4.2-1 at
 *   mid-span between them; past an outer line, Eq. 4.2-2 on that line's.
 *
 * It is the story's own racking. A story below turning on its hold-downs adds
 * to the ones above and is not in it, which the read says.
 *
 * Anything a check needs that is not stated refuses the check.
 */

const FT = 304.8;
const IN = 25.4;
/** Past an outer line by up to this is the wall's thickness and the panel's edge. */
const EDGE_MM = FT;
/** Lines whose walls stand within this of one another are one story. */
const STORY_MM = 600;
const TORSION = 1.2;

export interface StoryDriftRead {
  readonly diaphragmId: string;
  readonly caseId: string;
  readonly kind: ForceKind;
  readonly dir: LateralDirection;
  /** Inches at the system's force basis, not amplified: at the edge or mid-span where the total is greatest. */
  readonly walls: number;
  readonly diaphragm: number;
  readonly total: number;
  readonly where: string;
  readonly heightIn: number;
  /** Rigid, with accidental torsion: the greater end's wall deflection over the average of the two. */
  readonly torsionRatio: number | null;
}

type Input = Pick<LateralSystemRead, "id" | "settings" | "cases" | "diaphragms" | "lines" | "segments" | "demands" | "lineResults" | "spans"> & { readonly refusal: string | null; readonly sdpwsRefusal: string | null };

const most = (xs: readonly number[]) => xs.reduce((m, x) => Math.max(m, x), 0);

/** A counted segment's deflection for a unit shear, or why it has none. */
export function segmentDeflection(s: LateralSegment, wall: Parameters<typeof wallDeflection>[0], vPlf: number): ReturnType<typeof wallDeflection> {
  if (s.whole?.method === "ftao") {
    const force = (vPlf * s.effectiveMm) / FT;
    return ftaoDeflection(wall, { hFt: s.heightMm / FT, sillFt: s.whole.sillMm / FT, piers: s.whole.pieces.map((p) => ({ bFt: p.counts / FT, vPlf: force * (p.shearPerUnit ?? 0) })) });
  }
  // §4.3.4.2: a perforated wall by the same equation, on vmax and the summed lengths of its segments.
  return wallDeflection(wall, { vPlf, hFt: s.heightMm / FT, bFt: (s.whole?.method === "perforated" ? s.whole.sumBMm : s.lengthMm) / FT });
}

export function storyDesign(input: Input): { readonly capacity: readonly CapacityCheck[]; readonly findings: readonly LateralFinding[]; readonly drifts: readonly StoryDriftRead[] } {
  const { settings, lines, cases, demands } = input;
  const capacity: CapacityCheck[] = [];
  const findings: LateralFinding[] = [];
  const drifts: StoryDriftRead[] = [];
  const sdc = settings.options.seismicDesignCategory?.sdc ?? null;
  const basis = settings.basis?.basis;
  const barred = input.refusal ?? input.sdpwsRefusal ?? (basis ? null : "no force basis is stated");
  const wallOf = (s: LateralSegment) => settings.wallTypes[s.typeId]?.sdpws;
  const specOf = (id: string) => settings.diaphragms.find((d) => d.id === id);
  const seen = new Set<string>();
  const find = (code: string, severity: LateralFinding["severity"], ids: readonly string[], message: string) => { const k = `${code}|${message}`; if (!seen.has(k)) { seen.add(k); findings.push({ code, severity, ids: [input.id, ...ids], message }); } };
  const push = (c: Omit<CapacityCheck, "ratio" | "status">, why?: string | null) => {
    const refusal = barred ?? why ?? null;
    const status = refusal ? "refused" : c.capacity === null ? "not_stated" : c.demand <= c.capacity * (1 + 1e-9) ? "ok" : "over";
    capacity.push({ ...c, capacity: refusal ? null : c.capacity, ratio: !refusal && c.capacity ? c.demand / c.capacity : null, status, how: refusal ?? c.how ?? null });
  };
  const designed = settings.diaphragms.some((d) => d.sdpws) || Object.values(settings.wallTypes).some((t) => t.sdpws);
  if (!designed) return { capacity, findings, drifts };

  /** A line's deflection in one case, inches: its walls move together, so the greatest of them. */
  const lineDeflection = (l: LateralLine, caseId: string): { readonly ok: true; readonly in: number } | { readonly ok: false; readonly why: string } => {
    let worst = 0;
    const counted = l.segments.filter((s) => s.counted);
    if (!counted.length) return { ok: false, why: `line ${l.id} has no counted wall` };
    for (const s of counted) {
      const w = wallOf(s);
      if (!w) return { ok: false, why: `line ${l.id} has a wall that states an allowable, not an SDPWS assembly` };
      const unfit = conditionsRefusal(wallConditions(w, { heightFt: s.heightMm / FT, sdc }));
      if (unfit) return { ok: false, why: `line ${l.id}: ${unfit}` };
      const v = (demands.find((d) => d.segmentId === s.id && d.caseId === caseId)?.unitShear ?? 0) / PLF_N_PER_MM;
      // An unloaded line does not move: Δa is stated at the induced shear.
      const d = v < 1e-6 ? null : segmentDeflection(s, w, v);
      if (d && !d.ok) return { ok: false, why: `line ${l.id}: its deflection needs ${d.missing.join(", ")}` };
      worst = Math.max(worst, d?.ok ? d.total : 0);
    }
    return { ok: true, in: worst };
  };

  const torsional = new Map<string, "irregular" | "regular" | string>();
  for (const d of input.diaphragms) {
    const spec = specOf(d.id);
    const own = lines.filter((l) => l.diaphragmId === d.id);
    if (!spec || !own.length) continue;
    const levels = new Set(own.map((l) => Math.round(l.baseZ / STORY_MM)));
    for (const dir of ["x", "y"] as const) {
      const sup = own.filter((l) => l.dir === dir).sort((a, b) => a.position - b.position);
      const spans = (caseId: string) => input.spans.filter((s) => s.diaphragmId === d.id && s.dir === dir && s.caseId === caseId && s.c1 - s.c0 > EDGE_MM);
      const loaded = cases.filter((c) => c.dir === dir && Math.abs(spec.forces[dir]?.[c.kind]?.lb ?? 0) > 0 || (c.dir === dir && input.lineResults.some((r) => r.caseId === c.id && sup.some((l) => l.id === r.lineId) && Math.abs(r.force) > 1)));
      const ends = (sup[0] && sup.length > 1) ? [sup[0], sup[sup.length - 1] as LateralLine] as const : null;
      for (const c of loaded) {
        const first = ends?.[0];
        const last = ends?.[1];
        const limit = settings.options.drift?.[c.kind];
        const subject = `${d.id} (${dir})`;
        const height = most(sup.flatMap((l) => l.segments.filter((s) => s.counted).map((s) => s.heightMm))) / IN;
        const walls = sup.map((l) => ({ l, d: lineDeflection(l, c.id) }));
        const bad = walls.find((w) => !w.d.ok)?.d;
        let why: string | null = bad && !bad.ok ? bad.why : !first || !last ? `only one line holds it in ${dir}` : levels.size > 1 ? "its walls stand at more than one level" : null;
        let best: Omit<StoryDriftRead, "diaphragmId" | "caseId" | "kind" | "dir" | "heightIn" | "torsionRatio"> | null = null;
        let ratio: number | null = null;
        if (!why && first && last) {
          const at = (l: LateralLine) => { const w = walls.find((x) => x.l === l)?.d; return w?.ok ? w.in : 0; };
          const carried = (p: number) => at(first) + ((at(last) - at(first)) * (p - first.position)) / (last.position - first.position);
          const all = spans(c.id);
          const over = all.filter((s) => s.from === null || s.to === null);
          const parts: { walls: number; diaphragm: number; where: string }[] = sup.map((l) => ({ walls: at(l), diaphragm: 0, where: `line ${l.id}` }));
          const [e0, e1] = [Math.min(first.position, ...over.map((s) => s.c0)), Math.max(last.position, ...over.map((s) => s.c1))];
          if (distributionIn(d, c) === "rigid") {
            const [a, b] = [carried(e0), carried(e1)];
            if (a + b > 0) ratio = Math.max(a, b) / ((a + b) / 2);
          } else {
            for (const s of all.filter((x) => x.from !== null && x.to !== null)) {
              const [a, b] = [walls.find((w) => Math.abs(w.l.position - s.c0) < 60), walls.find((w) => Math.abs(w.l.position - s.c1) < 60)];
              const r = spanDeflection(d, dir, s, c.id);
              if (typeof r === "string") why = r;
              else parts.push({ walls: Math.max(a?.d.ok ? a.d.in : 0, b?.d.ok ? b.d.in : 0), diaphragm: r, where: `mid-span, ${s.from} to ${s.to}` });
            }
          }
          for (const s of over) {
            const low = s.from === null;
            const edge = low ? s.c0 : s.c1;
            const r = cantilever(d, dir, s, c.id);
            if (typeof r === "string") why = r;
            else parts.push({ walls: distributionIn(d, c) === "rigid" ? Math.max(0, carried(edge)) : at(low ? first : last), diaphragm: r, where: `the open edge past line ${low ? first.id : last.id}` });
          }
          if (!why) {
            const top = parts.reduce((m, p) => (p.walls + p.diaphragm > m.walls + m.diaphragm ? p : m));
            best = { ...top, total: top.walls + top.diaphragm };
          }
        }
        if (best) drifts.push({ diaphragmId: d.id, caseId: c.id, kind: c.kind, dir, heightIn: height, torsionRatio: ratio, ...best });
        if (c.kind === "seismic" && distributionIn(d, c) === "rigid") {
          const k = `${d.id}|${dir}`;
          const was = torsional.get(k);
          const now = why ?? (c.torsion === 0 ? "no accidental eccentricity is stated for this rigid diaphragm (ASCE 7 12.8.4.2)" : ratio !== null && ratio > TORSION + 1e-9 ? "irregular" : "regular");
          if (was === undefined || now === "irregular" || (was === "regular" && now !== "regular")) torsional.set(k, was === "irregular" ? was : now);
        }
        if (!limit) continue;
        const seismic = c.kind === "seismic" ? settings.options.drift?.seismic : undefined;
        const amplify = seismic ? seismic.cd / seismic.ie : 1;
        const asd = seismic && basis === "asd" ? "seismic drift is worked out from strength-level forces (ASCE 7 12.8.6), and this system's are ASD" : null;
        if (why) find("story-drift-incomplete", "warning", [d.id], `Story drift at ${subject} is not checked: ${why}.`);
        push({
          what: "story_drift", subject: `${subject} ${c.id}`, elementId: d.id, kind: c.kind, demand: best ? best.total * amplify : 0, capacity: height ? limit.maxRatio * height : null, unit: "in", source: limit.source,
          how: best ? `at ${best.where}: walls ${best.walls.toFixed(3)} + diaphragm ${best.diaphragm.toFixed(3)} in${seismic ? `, x Cd ${seismic.cd} / Ie ${seismic.ie}` : ""}; this story's own racking` : null,
        }, why ?? asd);
      }
      openFront(d, dir, loaded.map((c) => c.id));
    }
  }

  /** Eq. 4.2-1 between two lines, where it applies. */
  function spanDeflection(d: LateralDiaphragm, dir: LateralDirection, s: Input["spans"][number], caseId: string): number | string {
    const spec = specOf(d.id)?.sdpws;
    if (!spec) return `diaphragm ${d.id} states no SDPWS assembly`;
    const unfit = conditionsRefusal(diaphragmConditions(spec, dir));
    if (unfit) return unfit;
    const plan = notRectangular(d.shape);
    if (plan) return `Eq. 4.2-1 does not cover diaphragm ${d.id}: ${plan}`;
    if (loadedAbove(d.id, dir)) return `Eq. 4.2-1 does not cover diaphragm ${d.id}: a shear wall line above loads it`;
    // The equation is for the span's own uniform load: v is wL/2 over the depth, whatever a neighbouring span adds.
    const c = cases.find((x) => x.id === caseId);
    const force = c ? (specOf(d.id)?.forces[dir]?.[c.kind]?.lb ?? 0) : 0;
    const own = (force * (s.c1 - s.c0)) / width(d, dir) / 2 / (s.depth / FT);
    // Where it is the only span, the lines' own shear, which has the strip past their centrelines in it.
    const held = lines.filter((l) => l.diaphragmId === d.id && l.dir === dir);
    const alone = held.length === 2 && !input.spans.some((x) => x.diaphragmId === d.id && x.dir === dir && x.caseId === caseId && x !== s && x.c1 - x.c0 > EDGE_MM);
    const v = alone ? Math.max(own, most(input.lineResults.filter((r) => r.caseId === caseId && held.some((l) => l.id === r.lineId)).map((r) => r.diaphragmShear)) / PLF_N_PER_MM) : own;
    const r = diaphragmDeflection(spec, { dir, vPlf: v, lFt: (s.c1 - s.c0) / FT, wFt: s.depth / FT });
    return r.ok ? r.total : `diaphragm ${d.id}'s deflection needs ${r.missing.join(", ")}`;
  }

  /** Eq. 4.2-2 past an outer line: shear and bending of the overhang alone, held at the line. */
  function cantilever(d: LateralDiaphragm, dir: LateralDirection, s: Input["spans"][number], caseId: string): number | string {
    const spec = specOf(d.id)?.sdpws;
    if (!spec) return `diaphragm ${d.id} states no SDPWS assembly`;
    const unfit = conditionsRefusal(diaphragmConditions(spec, dir));
    if (unfit) return unfit;
    const plan = notRectangular(d.shape);
    if (plan) return `Eq. 4.2-2 does not cover diaphragm ${d.id}: ${plan}`;
    if (loadedAbove(d.id, dir, [s.c0, s.c1])) return `Eq. 4.2-2 does not cover diaphragm ${d.id}: a shear wall line above stands on its overhang`;
    const c = cases.find((x) => x.id === caseId);
    const force = c ? (specOf(d.id)?.forces[dir]?.[c.kind]?.lb ?? 0) : 0;
    const v = (force * (s.c1 - s.c0)) / width(d, dir) / (s.depth / FT);
    const r = cantileverDeflection(spec, { dir, vPlf: v, lFt: (s.c1 - s.c0) / FT, wFt: s.depth / FT });
    return r.ok ? r.total : `the overhang of diaphragm ${d.id}: its deflection needs ${r.missing.join(", ")}`;
  }
  function width(d: LateralDiaphragm, dir: LateralDirection): number {
    const vs = d.shape.outline.map((p) => alongOf(dir === "x" ? "y" : "x", p));
    return Math.max(...vs) - Math.min(...vs) || 1;
  }
  function loadedAbove(id: string, dir: LateralDirection, within?: readonly [number, number]): boolean {
    return lines.some((l) => l.dir === dir && (!within || (l.position > within[0] + 1 && l.position < within[1] - 1)) && l.segments.some((x) => x.base.some((b) => b.on.kind === "diaphragm" && b.on.id === id)));
  }

  /** §4.2.6 for each side past an outer line, and Table 4.2.2 for wind. */
  function openFront(d: LateralDiaphragm, dir: LateralDirection, caseIds: readonly string[]): void {
    const spec = specOf(d.id);
    const over = input.spans.filter((s) => s.diaphragmId === d.id && s.dir === dir && caseIds.includes(s.caseId) && (s.from === null || s.to === null) && s.c1 - s.c0 > EDGE_MM);
    const sides = over.filter((s, i, all) => all.findIndex((x) => (x.from === null) === (s.from === null)) === i);
    const seismic = caseIds.some((id) => cases.find((c) => c.id === id)?.kind === "seismic");
    for (const s of sides) {
      const line = s.from ?? s.to ?? "";
      const subject = `${d.id} (${dir}, past ${line})`;
      const lFt = (s.c1 - s.c0) / FT;
      const at = { subject, elementId: d.id };
      if (!spec?.sdpws) {
        find("open-front-assembly", "warning", [d.id], `Diaphragm ${d.id} runs ${lFt.toFixed(1)} ft past line ${line} for load in ${dir}, and states no SDPWS assembly: SDPWS 4.2.6 is not checked for it.`);
        continue;
      }
      const depth = Math.min(...over.filter((x) => (x.from === null) === (s.from === null)).map((x) => x.depth)) / FT;
      const ratio = depth > 0 ? lFt / depth : Infinity;
      if (lFt <= OPEN_FRONT_EXEMPT_FT + 1e-6) {
        find("open-front-exempt", "info", [d.id], `Diaphragm ${d.id} runs ${lFt.toFixed(1)} ft past line ${line} for load in ${dir}: at 6 ft or less it is outside SDPWS 4.2.6.1 (its exception). Its chord and shear are in the diaphragm's own checks.`);
        continue;
      }
      if (!seismic) continue;
      const stories = storyCount();
      const t = torsional.get(`${d.id}|${dir}`);
      const flexible = d.distribution === "flexible" ? "SDPWS 4.2.6.1(3) models an open front diaphragm as semi-rigid or rigid for seismic load, and this one is stated flexible" : null;
      const unknown = t !== undefined && t !== "irregular" && t !== "regular" ? `whether it is torsionally irregular is not established: ${t}` : null;
      const limit = t === "irregular" ? (stories > 1 ? 0.67 : 1) : 1.5;
      const why = flexible ?? unknown;
      if (why) find("open-front-refused", "error", [d.id], `The open front of diaphragm ${d.id} past line ${line} is not checked for seismic load in ${dir}: ${why}.`);
      push({ ...at, what: "cantilever_aspect", kind: "seismic", demand: ratio, capacity: limit, unit: "ratio", source: "SDPWS-2021 4.2.6.1(2)", how: `L'/W' at most ${limit}${t === "irregular" ? `: torsionally irregular, ${stories > 1 ? "over one story" : "one story"}` : ""}` }, why);
      push({ ...at, what: "cantilever_length", kind: "seismic", demand: lFt, capacity: 35, unit: "ft", source: "SDPWS-2021 4.2.6.1(4)", how: "L' at most 35 ft" }, flexible);
      if (!settings.options.drift?.seismic) find("open-front-drift", "error", [d.id], `The open front of diaphragm ${d.id} needs the story drift at its edge checked for seismic load (SDPWS 4.2.6.1(3)): state options.drift.seismic.`);
    }
  }
  function storyCount(): number {
    return new Set(lines.map((l) => Math.round(l.baseZ / STORY_MM))).size;
  }

  // §4.2.5.1: what a torsional irregularity asks of the diaphragm.
  if (sdc !== "A") for (const [k, state] of torsional) {
    const [id = "", dir = ""] = k.split("|");
    const spec = specOf(id)?.sdpws;
    if (state === "regular" || !spec) continue;
    const why = state !== "irregular" ? `torsional irregularity is not established: ${state}` : sdc === null ? "the Seismic Design Category is not stated" : null;
    if (why) find("torsion-unknown", "warning", [id], `Diaphragm ${id} for load in ${dir}: ${why}. SDPWS 4.2.5.1 is not checked.`);
    else find("torsion-irregular", "warning", [id], `Diaphragm ${id} is torsionally irregular for load in ${dir}: one edge moves more than ${TORSION} times the average with accidental torsion. ASCE 7 Table 12.3-1 and the sections it names apply; only SDPWS 4.2.5.1's aspect ratio and the edge drift are checked here.`);
    const most1 = most(input.spans.filter((s) => s.diaphragmId === id && s.dir === dir && s.from !== null && s.to !== null && s.depth > 0).map((s) => (s.c1 - s.c0) / s.depth));
    if (most1 > 0) push({ what: "torsional_aspect", subject: `${id} (${dir})`, elementId: id, kind: "seismic", demand: most1, capacity: 1.5, unit: "ratio", source: "SDPWS-2021 4.2.5.1", how: "a torsionally irregular structure's wood structural panel diaphragm, L/W at most 1.5" }, why);
  }

  // §4.1.8: each story's shear strength against the story above, and §4.1.10.
  const seismicCases = cases.filter((c) => c.kind === "seismic");
  const high = sdc !== null && /^[DEF]/.test(sdc);
  if (seismicCases.length && sdc === null && storyCount() > 1) find("sdc-story", "info", [], "No Seismic Design Category is stated: SDPWS 4.1.8 (a story no weaker than the one above, in D to F) is not checked.");
  if (high) for (const dir of ["x", "y"] as const) {
    const of = seismicCases.filter((c) => c.dir === dir);
    if (!of.length) continue;
    const byStory = new Map<number, LateralLine[]>();
    for (const l of lines.filter((x) => x.dir === dir)) { const k = [...byStory.keys()].find((z) => Math.abs(z - l.baseZ) <= STORY_MM) ?? l.baseZ; byStory.set(k, [...(byStory.get(k) ?? []), l]); }
    const stories = [...byStory.entries()].sort((a, b) => a[0] - b[0]).map(([, ls]) => ls);
    const strength = (ls: readonly LateralLine[]): number | string => {
      let sum = 0;
      for (const l of ls) for (const s of l.segments.filter((x) => x.counted)) {
        const w = wallOf(s);
        if (!w) return `line ${l.id} states an allowable, not an SDPWS assembly`;
        const unfit = conditionsRefusal(wallConditions(w, { heightFt: s.heightMm / FT, sdc }));
        const cap = wallCapacity(w, { basis: basis ?? "asd", kind: "seismic", aspect: s.whole ? 1 : s.aspect, sharesLine: l.segments.filter((x) => x.counted).length > 1, whole: !!s.whole, sdc });
        if (unfit || !cap.ok) return `line ${l.id}: ${unfit ?? (cap.ok ? "" : cap.why)}`;
        sum += (cap.plf * s.effectiveMm) / FT;
      }
      return sum;
    };
    stories.forEach((ls, i) => {
      const above = stories[i + 1];
      if (!above) return;
      const [here, up] = [strength(ls), strength(above)];
      const why = typeof here === "string" ? here : typeof up === "string" ? up : null;
      const subject = `story ${i + 1} (${dir})`;
      if (typeof here !== "number" || typeof up !== "number") {
        find("story-strength-incomplete", "warning", ls.flatMap((l) => l.walls), `The strength of ${subject} against the story above is not checked: ${why}.`);
        push({ what: "story_strength", subject, kind: "seismic", demand: 0, capacity: null, unit: "lb", source: "SDPWS-2021 4.1.8", how: null }, why);
        return;
      }
      const v = most(of.map((c) => ls.reduce((t, l) => t + Math.abs(input.lineResults.find((r) => r.lineId === l.id && r.caseId === c.id)?.force ?? 0), 0))) / LB_N;
      const excepted = here < up && here > 0 && v / here < here / up;
      push({
        what: "story_strength", subject, kind: "seismic", demand: excepted ? v : up, capacity: excepted ? (here * here) / up : here, unit: "lb", source: `SDPWS-2021 4.1.8${excepted ? " exception" : ""}`,
        how: `Vr ${Math.round(here)} lb here and ${Math.round(up)} lb above${excepted ? `; allowed since V/Vr ${(v / here).toFixed(2)} is under ${(here / up).toFixed(2)}` : ""}`,
      });
    });
  }
  for (const [id, t] of Object.entries(settings.wallTypes)) {
    if (!t.toeNailed || !seismicCases.length) continue;
    if (sdc === null) { find("sdc-toe-nail", "warning", [], `Wall type ${id} hands its shear on through toe-nails: state the Seismic Design Category, since SDPWS 4.1.10 limits them in D to F.`); continue; }
    if (!high) continue;
    const plf = basis === "asd" ? 150 : 205;
    for (const s of input.segments.filter((x) => x.counted && x.typeId === id)) {
      const v = most(demands.filter((d) => d.segmentId === s.id && seismicCases.some((c) => c.id === d.caseId)).map((d) => d.shear / s.lengthMm)) / PLF_N_PER_MM;
      push({ what: "toe_nail", subject: s.id, elementId: s.wallId, kind: "seismic", demand: v, capacity: plf, unit: "plf", source: "SDPWS-2021 4.1.10", how: `toe-nails carry at most ${plf} plf (${basis === "asd" ? "ASD" : "LRFD"}) of seismic shear in Seismic Design Category ${sdc}; their own capacity is separate` });
    }
  }
  return { capacity, findings, drifts };
}
