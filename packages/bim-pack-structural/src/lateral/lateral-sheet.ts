// SPDX-License-Identifier: Apache-2.0
import { lengthText, quantityText, unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { codeRecordKey } from "../code-record";
import { STRUCTURAL_LOADING_STANDARD_KEY } from "../governing-loading-standard";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { printableCalcText } from "../calc-words";
import { LB_N } from "./lateral-demand";
import { feetIn } from "../feet-text";
import { capacityNumber, lateralSystemOf, type CapacityCheck, type ChordPath, type LateralSystemRead } from "./lateral-from-model";
import { isLateralSystem } from "./lateral-settings";

/**
 * `struct.lateral_schedule` as a live block about a lateral system: its
 * calculation report and schedules. The basis and the code of record; the
 * stated story forces; each diaphragm's distribution, unit shear and chord
 * force; each line's force by case; the shear wall schedule (segments,
 * lengths, aspect ratios, unit shears, hold-down forces, the stated
 * capacities and their ratios); the hold-down and chord path schedule; the
 * collectors; torsion; the foundation reactions; equilibrium; the findings.
 * Geometry, demand and capacity are separate tables. Worked out on every read.
 */

export const LATERAL_SHEET_ID = "struct.lateral_schedule";
const ROWS = 60;


function toText(c: ChordPath): string {
  return c.to.kind === "missing" ? `NOTHING (${c.to.why})` : c.to.kind === "through_wall" ? `through wall ${c.to.id} (post + tie needed)` : c.to.kind === "segment" ? `segment ${c.to.id} below` : `footing ${c.to.id}`;
}

export function lateralReportSections(read: LateralSystemRead, units: UnitSystem, governing = false) {
  const f = (n: number) => quantityText(units, "force", n);
  const v = (nPerMm: number) => quantityText(units, "line_load", nPerMm * 1000);
  const caseIds = read.cases.map((c) => c.id);
  const maxOf = (xs: readonly number[]) => (xs.length ? Math.max(...xs) : 0);
  const demandOf = (segmentId: string, kind: "wind" | "seismic") => read.demands.filter((d) => d.segmentId === segmentId && read.cases.find((c) => c.id === d.caseId)?.kind === kind);
  const cap = (what: string, subject: string, kind: string) => read.capacity.find((c) => c.what === what && c.subject === subject && c.kind === kind);
  const capText = (c: ReturnType<typeof cap>) => (!c ? "-" : c.status === "refused" ? "not compared" : c.status === "not_stated" ? "not stated" : `${capacityNumber(c.capacity ?? 0, c.unit, !c.how)} ${c.unit} (${(c.ratio ?? 0).toFixed(2)}${c.status === "over" ? " OVER" : ""})`);
  // The greatest of each over the cases, and where the chord goes first (every case takes the same path).
  const chordRows = new Map<string, { from: string; tension: number; compression: number; dead: number; first: ChordPath }>();
  for (const c of read.chords) {
    const had = chordRows.get(c.from);
    if (!had) chordRows.set(c.from, { from: c.from, tension: c.tension, compression: c.compression, dead: c.vertical.dead, first: c });
    else { had.tension = Math.max(had.tension, c.tension); had.compression = Math.max(had.compression, c.compression); }
  }
  const openingRows = new Map<string, LateralSystemRead["openings"][number]>();
  for (const o of read.openings) { const k = `${o.diaphragmId}|${o.opening}|${o.dir}`; const had = openingRows.get(k); if (!had || o.shear > had.shear) openingRows.set(k, o); }
  return [
    { title: "Basis (stated, not computed)", headers: ["Item", "Value", "Source"], rows: [
      ["Force basis", read.settings.basis ? read.settings.basis.basis.toUpperCase() : "NOT STATED", read.settings.basis ? printableCalcText(read.settings.basis.source) : "-"],
      ["Loading standard", read.codeOfRecord.ok ? "ASCE 7 recorded" : "NOT CONFIRMED", printableCalcText(read.codeOfRecord.text)],
      ["Dead load factor (overturning)", read.settings.options.deadFactor ? String(read.settings.options.deadFactor.factor) : "none: no dead load resists", read.settings.options.deadFactor ? printableCalcText(read.settings.options.deadFactor.source) : "-"],
      ["Hold-down offset from segment end", read.settings.options.holdDownOffsetIn ? lengthText(read.settings.options.holdDownOffsetIn.in * 25.4, units) : "0 (at the end)", read.settings.options.holdDownOffsetIn ? printableCalcText(read.settings.options.holdDownOffsetIn.source) : "-"],
      ["Collector factor", read.settings.options.collectorFactor ? String(read.settings.options.collectorFactor.factor) : "1 (unamplified)", read.settings.options.collectorFactor ? printableCalcText(read.settings.options.collectorFactor.source) : "-"],
    ] },
    { title: read.settings.options.loads ? "Story forces (worked out from stated pressures and weights where it says so)" : "Stated story forces", headers: ["Diaphragm", "Direction", "Wind", "Seismic", "Source"], rows: read.settings.diaphragms.flatMap((d) => (["x", "y"] as const).map((dir) => [d.id, dir, d.forces[dir]?.wind ? `${d.forces[dir]?.wind?.lb} lb` : "not stated", d.forces[dir]?.seismic ? `${d.forces[dir]?.seismic?.lb} lb` : "not stated", printableCalcText([d.forces[dir]?.wind?.source, d.forces[dir]?.seismic?.source].filter(Boolean).join("; ") || "-")])) },
    { title: "Diaphragms (geometry and demand)", headers: ["Diaphragm", "Distribution", "Area", "Greatest unit shear", "Greatest chord force (span)"], rows: read.diaphragms.map((d) => {
      const sp = read.spans.filter((s) => s.diaphragmId === d.id).sort((a, b) => b.chord - a.chord)[0];
      const us = maxOf(read.lineResults.filter((r) => read.lines.find((l) => l.id === r.lineId)?.diaphragmId === d.id).map((r) => r.diaphragmShear));
      const cut = read.sections.filter((s) => s.diaphragmId === d.id).sort((a, b) => b.unitShear - a.unitShear)[0];
      return [d.id, d.distribution === "semi_rigid" ? "semi-rigid (envelope)" : d.distribution, quantityText(units, "area", d.areaMm2 / 1e6), cut && cut.unitShear > us * 1.01 ? `${v(cut.unitShear)} (where it is ${lengthText(cut.depth, units)} deep, ${cut.caseId})` : v(us), sp ? `${f(sp.chord)} (${sp.from ?? "edge"} to ${sp.to ?? "edge"}, ${sp.caseId})` : "-"];
    }) },
    ...(read.openings.length ? [{ title: "Openings through diaphragms (greatest over the cases, by statics)", headers: ["Opening", "Load", "Length", "Sheathing left beside it", "Unit shear beside it", "Tie at its corners", "Case"], rows: [...openingRows.values()].slice(0, ROWS).map((o) => [`${o.diaphragmId} opening ${o.opening}`, o.dir, lengthText(o.lengthMm, units), lengthText(o.netMm, units), v(o.shear), f(o.tie), o.caseId]) }] : []),
    { title: "Shear wall lines (demand by case)", headers: ["Line", "Dir", "Supports", "Stands on", "Counted length", ...caseIds], rows: read.lines.map((l) => [
      l.id, l.dir, l.diaphragmId, l.standsOn.kind === "diaphragm" ? l.standsOn.id : l.standsOn.kind === "foundation" ? "footings" : l.standsOn.kind === "mixed" ? l.standsOn.on.join(" and ") : "NOTHING", lengthText(l.countedLengthMm, units),
      ...caseIds.map((c) => f(Math.abs(read.lineResults.find((r) => r.lineId === l.id && r.caseId === c)?.force ?? 0))),
    ]) },
    { title: "Shear wall schedule (segments: geometry, demand, stated capacity)", headers: ["Segment", "Type", "Length", "Height", "h/b", "v wind", "Capacity wind", "v seismic", "Capacity seismic", "Hold-down T", "Chord C"], rows: read.segments.slice(0, ROWS).map((s) => {
      const w = demandOf(s.id, "wind");
      const sz = demandOf(s.id, "seismic");
      const all = read.demands.filter((d) => d.segmentId === s.id);
      return [s.id, s.typeId, lengthText(s.lengthMm, units), lengthText(s.heightMm, units), `${s.aspect.toFixed(2)}${s.counted ? "" : " NOT COUNTED"}`,
        w.length ? v(maxOf(w.map((d) => d.unitShear))) : "-", capText(cap("unit_shear", s.id, "wind")),
        sz.length ? v(maxOf(sz.map((d) => d.unitShear))) : "-", capText(cap("unit_shear", s.id, "seismic")),
        s.counted ? f(maxOf(all.map((d) => d.tension))) : "-", s.counted ? f(maxOf(all.map((d) => d.compression))) : "-"];
    }) },
    { title: "Hold-downs and chord paths (greatest over the cases)", headers: ["Chord", "Tension", "Compression", "Dead load in both", "Stated hold-down", "Goes to"], rows: [...chordRows.values()].slice(0, ROWS).map((c) => {
      const seg = c.from.split(":")[0] ?? "";
      return [c.from, f(c.tension), f(c.compression), f(c.dead), capText(cap("hold_down", seg, "any")), printableCalcText(toText(c.first))];
    }) },
    { title: "Collectors and drag struts (greatest over the cases)", headers: ["Line", "Collector force", "At", "Case"], rows: read.lines.map((l) => {
      const rs = read.lineResults.filter((r) => r.lineId === l.id && r.collector);
      const best = rs.sort((a, b) => (b.collector?.force ?? 0) - (a.collector?.force ?? 0))[0];
      return [l.id, best?.collector ? f(best.collector.force) : "not worked out", best?.collector ? lengthText(best.collector.at, units) : "-", best?.caseId ?? "-"];
    }) },
    ...(read.torsion.length ? [{ title: "Rigid diaphragm torsion", headers: ["Diaphragm", "Case", "Centre of rigidity", "Torsion about centroid"], rows: read.torsion.map((t) => [t.diaphragmId, t.caseId, t.rigidity ? `x ${t.rigidity.x === null ? "-" : lengthText(t.rigidity.x, units)}, y ${t.rigidity.y === null ? "-" : lengthText(t.rigidity.y, units)}` : "-", `${Math.round(t.moment / LB_N / 304.8)} lb-ft`]) }] : []),
    { title: "Foundation reactions (factored dead load + lateral; simultaneous each way, uplift negative)", headers: ["Footing", "Case", "Shear x, y (as stated)", "Dead load in it", "Vertical as stated", "Vertical reversed", "Envelope uplift", "Envelope compression"], rows: read.foundations.slice(0, ROWS).map((x) => [x.id, x.caseId, `${f(x.shearX)}, ${f(x.shearY)}`, f(x.vertical.dead), f(x.vertical.asStated), f(x.vertical.reversed), f(x.uplift), f(x.compression)]) },
    { title: "Equilibrium (applied = at footings + reaching nothing)", headers: ["Case", "Applied", "At footings", "Reaching nothing", "Residual", "Net across"], rows: read.equilibrium.map((e) => [e.caseId, f(e.applied), f(e.atFoundations), f(e.unresolved), f(e.residual), f(e.across)]) },
    { title: "Vertical equilibrium (segments' factored dead load = at footings + reaching nothing)", headers: ["Case", "Dead load", "At footings as stated", "At footings reversed", "Reaching nothing", "Residual"], rows: read.equilibrium.map(({ caseId, vertical: e }) => [caseId, f(e.dead), f(e.atFoundations.asStated), f(e.atFoundations.reversed), `${f(e.unresolved.asStated)}, ${f(e.unresolved.reversed)}`, `${f(e.residual.asStated)}, ${f(e.residual.reversed)}`]) },
    checksSection(read, governing),
    ...(read.sdpws ? sdpwsSections(read, units) : []),
    { title: "Review", headers: ["State"], rows: [[read.review.state === "current" ? `reviewed by ${read.review.by} on ${read.review.date} (${read.review.source})` : read.review.state === "stale" ? `review by ${read.review.by} is STALE: ${read.review.changed.join(", ")} changed` : "not reviewed"]] },
    ...(read.findings.length ? [{ title: "Findings", headers: ["Severity", "Finding"], rows: read.findings.slice(0, 40).map((x) => [x.severity, printableCalcText(feetIn(x.message, units))]) }] : []),
  ];
}

/**
 * The capacity checks, any that isn't a pass first, then by how much of the capacity is used, so a table cut at its
 * row limit drops only the lightest passes and says how many. `governing` keeps the worst of each kind of check, with every one that isn't a pass.
 */
function checksSection(read: LateralSystemRead, governing: boolean) {
  const rank = (c: CapacityCheck) => (c.status === "over" ? 0 : c.status === "refused" ? 1 : c.status === "not_stated" ? 2 : 3);
  const all = [...read.capacity].sort((x, y) => rank(x) - rank(y) || (y.ratio ?? 0) - (x.ratio ?? 0));
  const seen = new Set<string>();
  const kept = governing ? all.filter((c) => { const first = !seen.has(c.what); seen.add(c.what); return first || c.status !== "ok"; }) : all;
  const rows = kept.slice(0, ROWS);
  const listed = new Set(rows);
  const left = all.filter((c) => !listed.has(c));
  const more = !left.length ? "" : left.some((c) => c.status !== "ok") ? `: ${left.length} NOT LISTED, SOME NOT PASSING` : `: ${governing ? "the greatest of each kind; " : ""}${left.length} more pass`;
  return { title: `Capacity checks${more}`, headers: ["Check", "At", "Case", "Demand", "Stated", "Ratio", "Status", "Source"], rows: rows.map((c) => [c.what.replaceAll("_", " "), c.subject, c.kind, c.status === "refused" && c.demand === 0 ? "not worked out" : `${capacityNumber(c.demand, c.unit)} ${c.unit}`, c.capacity === null ? "-" : `${capacityNumber(c.capacity, c.unit, !c.how)} ${c.unit}`, c.ratio === null ? "-" : c.ratio.toFixed(2), c.status, printableCalcText(c.source ?? "-")]) };
}

/** The SDPWS design: the record, each assembly as stated, how each capacity came from vn, and the deflections by term. */
function sdpwsSections(read: LateralSystemRead, units: UnitSystem) {
  const { settings, sdpws } = read;
  const types = Object.entries(settings.wallTypes).flatMap(([id, t]) => (t.sdpws ? [{ id, w: t.sdpws }] : []));
  const ds = settings.diaphragms.flatMap((d) => (d.sdpws ? [{ id: d.id, w: d.sdpws }] : []));
  const how = new Map(read.capacity.filter((c) => c.how && (c.what === "unit_shear" || c.what === "diaphragm")).map((c) => [`${c.how}|${c.kind}`, c]));
  const inch = (v: number) => v.toFixed(3);
  return [
    { title: "SDPWS Code of Record", headers: ["State"], rows: [[printableCalcText(sdpws?.ok ? `SDPWS ${sdpws.record.edition} recorded (${sdpws.record.source})` : `NOT USED: ${sdpws?.reason ?? ""}`)]] },
    { title: types.some((t) => t.w.gypsum) ? "Sheathing assemblies (as stated)" : "Wood structural panel assemblies (as stated)", headers: ["Assembly", "Panel", "Nailing", "Blocked", "Framing", "G", "vn (nominal)", "Source of vn"], rows: [
      ...types.map(({ id, w }) => [`wall ${id}`, `${w.thicknessIn} in ${w.panel}`, `${w.nail.size} at ${w.nail.edgeIn}/${w.nail.fieldIn} in`, w.blocked ? "yes" : "no", `studs at ${w.studSpacingIn} in, ${w.edgeFramingIn}x at panel edges`, String(w.g.value), `${w.nominal.plf} plf`, printableCalcText(w.nominal.source)]),
      ...types.flatMap(({ id, w }) => { const o = w.otherFace; return o ? [[`wall ${id}, other face`, `${o.kind === "gypsum_wallboard" ? "" : `${o.thicknessIn} in `}${printableCalcText(o.panel)}`, o.kind === "gypsum_wallboard" ? "as Table 4.3C" : `${o.nail.size} at ${o.nail.edgeIn}/${o.nail.fieldIn} in`, o.blocked ? "yes" : "no", "same framing", "-", `${o.nominal.plf} plf`, printableCalcText(o.nominal.source)]] : []; }),
      ...ds.map(({ id, w }) => [`diaphragm ${id}`, `${w.thicknessIn} in ${w.panel}`, `${w.nail.size} at ${w.nail.edgeIn}/${w.nail.fieldIn} in`, w.blocked ? "yes" : "no", `framing at ${w.framingSpacingIn} in`, String(w.g.value), (["x", "y"] as const).flatMap((k) => (w.nominal[k] ? [`${k}: ${w.nominal[k].plf} plf`] : [])).join(", ") || "not stated", printableCalcText([w.nominal.x?.source, w.nominal.y?.source].filter(Boolean).join("; ") || "-")]),
    ] },
    { title: "How each capacity comes from vn (SDPWS 2021)", headers: ["At", "Case", "Capacity", "Factors"], rows: [...how.values()].slice(0, ROWS).map((c) => [c.subject, c.kind, c.capacity === null ? "not checked" : `${capacityNumber(c.capacity, c.unit)} ${c.unit}`, printableCalcText(feetIn(c.how ?? "-", units))]) },
    ...(read.deflections.length || read.diaphragmDeflections.length ? [{ title: `Deflections by term, inches (Eq. 4.3-1 and 4.2-1, at the ${settings.basis?.basis === "strength" ? "strength" : "ASD"} forces, not amplified)`, headers: ["At", "Case", "Bending", "Shear", "Anchorage or splices", "Total"], rows: [
      ...read.deflections.slice(0, ROWS).map((d) => [d.segmentId, d.kind, inch(d.bending), inch(d.shear), inch(d.slip), inch(d.total)]),
      ...read.diaphragmDeflections.map((d) => [`${d.diaphragmId} (${d.dir}, ${lengthText(d.spanFt * 304.8, units)} x ${lengthText(d.widthFt * 304.8, units)})`, d.kind, inch(d.bending), inch(d.shear), inch(d.slip), inch(d.total)]),
    ] }] : []),
    ...(read.segments.some((x) => x.whole) ? [{ title: "Walls with openings taken whole (SDPWS 4.3.2.2 and 4.3.5.6)", headers: ["Wall", "Method", "Effective length", "How"], rows: read.segments.flatMap((x) => (x.whole ? [[x.id, x.whole.method === "ftao" ? "force transfer" : "perforated", lengthText(x.effectiveMm, units),
      x.whole.method === "perforated" ? `Co ${x.whole.co.toFixed(3)} x sum of b ${lengthText(x.whole.sumBMm, units)}` : `governs at ${x.whole.governs}; greatest strap ${x.whole.strapMost.toFixed(3)} x V`]] : [])) }] : []),
    ...(read.storyDrifts.length ? [{ title: "Story drift, walls and diaphragm together, inches (each story's own racking, not amplified)", headers: ["Diaphragm", "Case", "At", "Walls", "Diaphragm", "Total", "Edge / average"], rows: read.storyDrifts.slice(0, ROWS).map((d) => [d.diaphragmId, d.caseId, d.where, inch(d.walls), inch(d.diaphragm), inch(d.total), d.torsionRatio === null ? "-" : d.torsionRatio.toFixed(2)]) }] : []),
  ];
}

/** The report is long: a sheet can place it as two blocks, the walls (method to chord paths) and the reactions (collectors to findings), or the second as two of its own, the forces and the checks (`governing`: the checks with only the greatest of each kind listed). */
function shownSections<S extends { readonly title: string }>(all: readonly S[], show: unknown): readonly S[] {
  const cut = all.findIndex((s) => s.title.startsWith("Collectors"));
  const checks = all.findIndex((s) => s.title.startsWith("Capacity checks"));
  // A second column can carry all the code factors, drift and review notes.
  // Split by the capacity section itself so every following section survives,
  // including findings on a system without SDPWS deflections.
  if (checks >= 0 && (show === "capacity" || show === "governing_capacity")) return all.slice(checks, checks + 1);
  if (checks >= 0 && show === "check_details") return all.slice(checks + 1);
  return show === "walls" ? all.slice(0, cut) : show === "reactions" ? all.slice(cut) : show === "forces" ? all.slice(cut, checks) : show === "checks" || show === "governing" ? all.slice(checks) : all;
}

export function lateralSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isLateralSystem(el)) return { refused: "Pick a lateral system for this block." };
  const units = unitSystemOf(model);
  const read = lateralSystemOf(model.elements, el, units);
  if (!read) return { refused: "Pick a lateral system for this block." };
  const state = read.complete ? (read.review.state === "current" ? "complete, reviewed" : "complete, NOT REVIEWED") : "INCOMPLETE OR OVER CAPACITY";
  return {
    template: LATERAL_SHEET_ID,
    title: `Lateral system ${el.id}: ${state}`,
    inputs: [
      { key: "lines", label: "Shear wall lines", unit: "1", bind: { from: "typed", value: read.lines.length }, basis: "engineer-defined" },
      { key: "segments", label: "Counted segments", unit: "1", bind: { from: "typed", value: read.segments.filter((s) => s.counted).length }, basis: "full-height pieces between openings" },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Stated forces and capacities", note: "Story forces, eccentricities, allowable unit shears, aspect limits, hold-down and anchorage allowables and factors are the engineer's, each with its source. None is looked up; no load combination is formed." },
      ...(read.settings.options.loads ? [{ section: "Story forces worked out from the model", note: "Wind: the stated net pressure on the projected face, half a story down and half a story up, with a roof's own height. A diaphragm behind another is not taken as sheltered. Seismic: the stated coefficient times the stated weights, shared by weight times height to the stated power. Pressures, coefficients and weights are the engineer's; compare them with the project's own loads." }] : []),
      ...(read.sdpws ? [{ section: "ANSI/AWC SDPWS-2021", note: "4.1.4 (ASD and LRFD factors), 4.1.7.3 (semi-rigid envelope), 4.1.8, 4.1.10, 4.2.2, 4.2.3 (Eq. 4.2-1, 4.2-2), 4.2.5.1, 4.2.6.1, 4.2.8.1, 4.2.8.1.2 (high load), 4.3.2.2, 4.3.2.3, 4.3.3, 4.3.4 (Eq. 4.3-1), 4.3.5.3, 4.3.5.4 (both faces), 4.3.5.5.1, 4.3.5.6, 4.3.6.4.3 (washers), 4.3.7.1, 4.3.7.5 (gypsum board) and the footnotes of Tables 4.2A, 4.2C and 4.3A. The nominal unit shears and Ga are the engineer's, read from those tables for the stated assembly. A force transfer wall deflects by the averaged method of APA T555. Forces round a floor opening are by statics, with points of inflection at the opening's middle: SDPWS gives no method. Not covered: sheathing other than wood structural panels and gypsum wallboard; the deflection of a diaphragm with an opening or another shape." }] : []),
      { section: "Not for construction", note: "A layout of lateral demands, not a design. Check every force, capacity, connection and detail before relying on it." },
    ],
    sections: shownSections([
      { title: "Method", headers: ["Step", "How"], rows: [
        ["Segments", "Full-height pieces of each listed wall between its openings (segmented method); a piece steeper than its type's stated aspect limit, or with none of it under the diaphragm it holds up, is not counted; one partly past the diaphragm's edge is counted whole and reported. A wall stated perforated or force transfer (SDPWS 4.3.5.6, 4.3.2.2) is one segment on its own line, and its force over its effective length is the unit shear checked."],
        ["Diaphragms", "Flexible: simple spans between each direction's lines, by the lever rule on the net plan area; area past an outer line is an overhang of its end span (that line takes its force and moment, the next line in is relieved, zero moment at the free edge); one line in a direction holds only load centred on it. Rigid: one body on line springs as stiff as their counted length, with torsion from the load's offset and any stated accidental eccentricity, both ways. Semi-rigid: every case is solved with it flexible (/f) and rigid (/r), and each check takes the larger (SDPWS 4.1.7.3). Beside an opening: the shear is carried by the sheathing left there, and the edge ties at its corners take that unit shear over half the opening's length."],
        ["Lines", "A line's force is shared by its counted segments by length (in a line of SDPWS walls, in proportion to capacity: SDPWS 4.3.5.5.1, exception 1); a segment standing on a listed floor puts its shear on that floor where the line is, and elsewhere on the footing under it (split by length where it is over both)."],
        ["Overturning", printableCalcText(`About the inset chords (e in from each end, arm d = b − 2e): the factored dead load f·D is shared by the two chords about its centroid, and the overturning adds V·h/d to one and takes it off the other. T is the greatest net uplift and C the greatest net compression, in that one condition: not the greatest compression with full gravity load. D is the stated wall weight and the gravity transfer's dead load leaving the wall within the segment, each load once: one a counted segment above has taken comes down in its chords. Each case is taken as stated and reversed; chords stack down onto segment ends within 150 mm, else need a post and tie, else reach a footing or nothing, and a footing's reaction is the signed sum of every chord on it at once.`)],
        ["Collectors", "The line's force comes in evenly over the diaphragm along it and goes out over its segments; the greatest difference is the collector force (times the stated factor)."],
      ] },
      ...lateralReportSections(read, units, request.options?.show === "governing" || request.options?.show === "governing_capacity"),
    ], request.options?.show),
    result: { key: "segments", label: "Counted shear wall segments (a lateral layout, not a design)" },
  };
}

export const LATERAL_SHEET: CalcSheetTemplateRow = {
  id: LATERAL_SHEET_ID,
  label: "Lateral system: shear wall schedule and calculation report (not a design)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => lateralSheetSpec(model, request),
};

/** The schedule follows the diaphragms, walls, openings, footings and gravity transfer it reads. */
export const LATERAL_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: LATERAL_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isLateralSystem(el)) return false;
    out.add(el.id);
    for (const dep of lateralSystemOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  // A wall or footing put under a chord, a member the gravity transfer now carries, or a new ASCE 7 record: what the read finds by place or by key.
  couldRead(elements, id, candidate) {
    const el = elements[id];
    if (!el || !isLateralSystem(el)) return false;
    return candidate.kind === "wall" || candidate.kind === "component" || (candidate.kind === "determination" && (candidate.determination.key === STRUCTURAL_LOADING_STANDARD_KEY || candidate.determination.key === codeRecordKey("sdpws")));
  },
};
