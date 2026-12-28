// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, quantityText, unitSystemOf, type ClassPlanGraphicsRow, type ModelState, type PlanGraphic } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { ROOF_UPLIFT_NOT_CHECKED, roofUpliftOf, type RoofUpliftRead, type UpliftForce, type UpliftJoint } from "./roof-uplift-from-model";
import { isRoofUplift, ROOF_UPLIFT_CLASS } from "./roof-uplift-settings";
import type { UpliftItem } from "./uplift-checks";
import { upliftLoadPathOf } from "./uplift-load-path";

/** A force under this prints as none, N. */
const LEAST_N = 2.2;
const most = (l: readonly UpliftJoint[]): UpliftJoint | null => l.reduce<UpliftJoint | null>((a, b) => (!a || b.worst.net > a.worst.net ? b : a), null);

/**
 * On its own level's plan: a cross at each stud line and post on that storey
 * that is pulled up, larger at an opening's jambs, and the greatest net uplift
 * into the top and out of the bottom of each wall. Nothing at coarse detail.
 */
export const ROOF_UPLIFT_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: ROOF_UPLIFT_CLASS, label: "Roof uplift path",
  planGraphics(el, ctx) {
    const units = ctx.unitSystem ?? "imperial";
    const read = ctx.detail === "coarse" ? null : roofUpliftOf(ctx.elements, el, units);
    if (!read) return [];
    const here = ctx.elements[ctx.levelId];
    const base = here?.kind === "level" ? here.elevationMm : 0;
    const next = elementsOfKind(ctx.elements, "level").flatMap((l) => (l.kind === "level" && l.elevationMm > base + 1 ? [l.elevationMm] : [])).sort((a, b) => a - b)[0] ?? Infinity;
    const out: PlanGraphic[] = [];
    const lb = (j: UpliftJoint | null) => (j && j.worst.net > LEAST_N ? quantityText(units, "force", j.worst.net) : "none");
    const shown = read.joints.filter((j) => (j.kind === "wall_base" || j.kind === "post_base") && j.z >= base - 300 && j.z < next - 300);
    for (const j of shown) {
      if (j.worst.net <= LEAST_N) continue;
      const k = j.jamb || j.kind === "post_base" ? 90 : 45;
      out.push({ form: "line", a: { x: j.at.x - k, y: j.at.y - k }, b: { x: j.at.x + k, y: j.at.y + k }, pen: "medium" }, { form: "line", a: { x: j.at.x - k, y: j.at.y + k }, b: { x: j.at.x + k, y: j.at.y - k }, pen: "medium" });
    }
    // A wall's text goes on the side away from the rest, clear of the framing over the rooms.
    const middle = { x: shown.reduce((n, j) => n + j.at.x, 0) / (shown.length || 1), y: shown.reduce((n, j) => n + j.at.y, 0) / (shown.length || 1) };
    for (const wall of new Set(shown.filter((j) => j.kind === "wall_base").map((j) => j.in))) {
      const w = ctx.elements[wall];
      if (w?.kind !== "wall") continue;
      const of = (kind: UpliftJoint["kind"]) => most(read.joints.filter((j) => j.in === wall && j.kind === kind));
      const rot = (Math.atan2(w.end.y - w.start.y, w.end.x - w.start.x) * 180) / Math.PI;
      const mid = { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 }, len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) || 1;
      const n = { x: -(w.end.y - w.start.y) / len, y: (w.end.x - w.start.x) / len }, side = n.x * (mid.x - middle.x) + n.y * (mid.y - middle.y) < 0 ? -1 : 1;
      const turn = rot > 90 || rot <= -90 ? rot + 180 : rot, up = { x: -Math.sin((turn * Math.PI) / 180), y: Math.cos((turn * Math.PI) / 180) };
      const clear = up.x * n.x * side + up.y * n.y * side > 0 ? 5 : 6.6;
      out.push({ form: "text", at: mid, text: `UPLIFT, MOST AT ONE STUD LINE: TOP ${lb(of("wall_top"))}, BASE ${lb(of("wall_base"))}`, heightMm: 1.6, rotationDeg: turn, anchor: "middle", paperOffsetMm: { x: n.x * side * clear, y: -n.y * side * clear } });
    }
    for (const j of shown) if (j.kind === "post_base") out.push({ form: "text", at: j.at, text: `UPLIFT ${lb(j)}`, heightMm: 1.6, rotationDeg: 0, anchor: "middle", paperOffsetMm: { x: 0, y: 5.5 } });
    return out;
  },
};

export const ROOF_UPLIFT_SHEET_ID = "struct.roof_uplift_schedule";
const KIND: Readonly<Record<UpliftJoint["kind"], string>> = { member_end: "member ends", truss: "truss bearings", wall_top: "wall, into the studs", wall_base: "wall, out of the studs", post_top: "post tops", post_base: "post bases" };
const ORDER: readonly UpliftJoint["kind"][] = ["member_end", "truss", "wall_top", "wall_base", "post_top", "post_base"];

/** Joints of one kind in one place, told by the worst. */
function groups(read: RoofUpliftRead): readonly { readonly kind: UpliftJoint["kind"]; readonly in: string; readonly jamb: boolean; readonly up: number; readonly count: number; readonly worst: UpliftJoint }[] {
  const by = new Map<string, UpliftJoint[]>();
  for (const j of read.joints) { const k = `${j.kind}|${j.kind === "truss" ? "" : j.in}|${j.jamb}`; (by.get(k) ?? by.set(k, []).get(k) as UpliftJoint[]).push(j); }
  return [...by.values()].flatMap((l) => { const worst = most(l); return worst ? [{ kind: worst.kind, in: worst.kind === "truss" ? "trusses" : worst.in, jamb: worst.jamb, up: l.filter((j) => j.worst.net > LEAST_N).length, count: l.length, worst }] : []; })
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.in.localeCompare(b.in) || Number(a.jamb) - Number(b.jamb));
}

export function roofUpliftSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? roofUpliftOf(model.elements, el, units) : null;
  if (!read) return { refused: "Pick a roof uplift set for this block." };
  const s = read.settings;
  const lb = (n: number) => quantityText(units, "force", n);
  const load = (n: number) => quantityText(units, "area_load", n, "psf");
  const parts = (f: UpliftForce) => [f.case, lb(f.wind), lb(f.stated), lb(f.dead), f.net > LEAST_N ? lb(f.net) : "stays down"].map(print);
  const trusses = read.trusses.length > 0;
  return {
    template: ROOF_UPLIFT_SHEET_ID,
    title: `Roof uplift load path: ${read.complete ? "carried to the foundations" : "INCOMPLETE"}`,
    inputs: [{ key: "joints", label: "Joints with uplift", unit: "1", bind: { from: "typed", value: read.joints.filter((j) => j.worst.net > LEAST_N).length }, basis: "on the gravity transfer's path" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Combination", note: read.combination ? `${read.combination}${trusses ? ", plus the trusses' net uplift as their supplier states it" : ""} (${read.standard}, ${s?.basis === "asd" ? "2.4.1" : "2.3.1"})` : `${read.standard}: nothing is combined` },
      { section: "Path", note: "The gravity transfer's own members, walls and supports. A load goes straight down where it lands and is not spread along a wall; over an opening the header takes it to the jambs." },
      { section: "Not covered", note: ROOF_UPLIFT_NOT_CHECKED },
    ],
    sections: [
      { title: "Uplift (strength level, on the roof's horizontal projection)", headers: ["Case", "Wind", "On", "Uplift", "Source"], rows: [
        ...read.pressures.map((p) => [print(p.case), print(`${p.method === null ? "not stated" : p.method === "components" ? "components" : `main, ${p.method}`}${p.direction ? `, ${p.direction}` : ""}`), print(p.members ? `${p.framing}: ${p.members.join(", ")}` : p.framing), load(p.psf), print(p.how ? `${p.how}; ${p.source}` : p.source)]),
        ...(s?.trusses ? [["every case", s.trusses.method === "components" ? "components" : s.trusses.method ? `main, ${s.trusses.method}` : "not stated", print(s.trusses.framing.join(", ")), `each truss's own (${s.trusses.basis})`, print(s.trusses.source)]] : []),
      ] },
      { title: "Dead load taken against it", headers: ["On", "Load", "Source"], rows: [
        ...(s?.resistingDead ?? []).map((d) => [print(d.framing), load(d.psf), print(d.source)]),
        ...(s?.wallWeight ?? []).map((w) => [print(w.wall), quantityText(units, "line_load", w.plf, "plf"), print(w.source)]),
        ...(s && !s.resistingDead.length && !s.wallWeight.length ? [["-", "none", "none stated"]] : []),
      ] },
      { title: "Net uplift, the worst of each kind of joint", headers: ["Joint", "On", "Pulled up", "Case", "Wind", "Truss net", "Dead", "Net uplift"], rows: groups(read).map((g) => [`${KIND[g.kind]}${g.jamb ? ", at jambs" : ""}`, print(g.in), `${g.up} of ${g.count}`, ...parts(g.worst.worst)]) },
      { title: "Into the foundations", headers: ["Foundation", "Case", "Wind", "Truss net", "Dead", "Net uplift"], rows: read.foundations.length ? read.foundations.map((f) => [print(f.id), ...parts(f.worst)]) : [["none", "-", "-", "-", "-", "-"]] },
      { title: "Balance before factors", headers: ["Case", "", "Wind", "Truss net", "Dead"], rows: read.balance.flatMap((b) => b.rows.filter((r) => r.what === "applied" || r.what === "foundations" || Math.max(Math.abs(r.wind), Math.abs(r.stated), Math.abs(r.dead)) > LEAST_N).map((r) => [print(b.case), { applied: "put on", foundations: "at foundations", other: "steel and concrete", nothing: "NOWHERE", residual: "left over" }[r.what], lb(r.wind), lb(r.stated), lb(r.dead)])) },
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? read.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "joints", label: "Joints with uplift (forces, not a check of any connection)" },
  };
}
export const ROOF_UPLIFT_SHEET: CalcSheetTemplateRow = { id: ROOF_UPLIFT_SHEET_ID, label: "Roof uplift load path", discipline: "structure", subjectKinds: ["component"], build: (model, request) => roofUpliftSheet(model, request) };
/** What is checked with the uplift, and the path as one list of links: roof, member, joint, hold-down, footing. */
export const ROOF_UPLIFT_CHECKS_SHEET_ID = "struct.roof_uplift_checks";
export function roofUpliftChecksSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const path = el ? upliftLoadPathOf(model.elements, el, units) : null;
  if (!path) return { refused: "Pick a roof uplift set for this block." };
  const c = path.checks, read = c.uplift, s = read.settings;
  const lb = (n: number) => quantityText(units, "force", n);
  const share = (n: number | null) => (n === null ? "-" : n.toFixed(2)), word = { ok: "ok", over: "OVER", unresolved: "NOT RESOLVED", stated: "-" } as const;
  const items = (l: readonly { readonly label: string; readonly items: readonly UpliftItem[]; readonly status: "ok" | "over" | "unresolved" }[]) => l.flatMap((m) => (m.items.length ? m.items.map((i) => [print(m.label), print(i.on), print(i.label), print(i.case || "-"), share(i.ratio), i.why ? print(`${word[i.status]}: ${i.why}`) : word[i.status]]) : [[print(m.label), "-", "-", "-", "-", word[m.status]]]));
  // The links above already say which joints and hold-downs have nothing on them.
  const count = (x: "over" | "unresolved") => path.links.filter((l) => l.status === x).length, open = count("unresolved"), short = count("over");
  // A link whose check has its own table above is counted here, not printed twice.
  const above = new Set(c.walls.flatMap((w) => w.items.map((i) => `${i.label.toLowerCase()}|${i.on}`))), footed = c.footings.some((f) => f.items.length);
  const listed = path.links.filter((l) => !(l.step === "load" || (l.step === "member" && c.members.length) || (l.step === "seat" && c.seats.length) || (l.step === "footing" && footed) || (l.step === "wall" && above.has(`${l.what}|${l.on}`))));
  // Of each member and footing, the check nearest its limit and every one that doesn't hold.
  const nearest = <T extends { readonly items: readonly UpliftItem[] }>(f: T): T => { const top = Math.max(...f.items.map((i) => i.ratio ?? 0)); return { ...f, items: f.items.filter((i) => i.status !== "ok" || i.ratio === top) }; };
  const more = path.unresolved.filter((x) => !/no connector is on them|nothing is stated or chosen/.test(x));
  return {
    template: ROOF_UPLIFT_CHECKS_SHEET_ID,
    title: `Roof uplift, checked to the ground: ${path.complete ? "every link holds" : "NOT ALL RESOLVED"}`,
    inputs: [{ key: "links", label: "Links not resolved or short", unit: "1", bind: { from: "typed", value: open + short }, basis: "of the load path below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Combination", note: `${read.combination ?? "none"} (${read.standard}). Earthquake is never added to wind, nor components wind to the shear walls' forces.${s?.lateral ? ` The engineer ${s.lateral.pairs ? `pairs ${s.lateral.pairs.map((p) => `${p.case} with wind in ${p.direction}`).join(", ")}` : `states ${s.cases.flatMap((x) => (x.direction && x.method !== "components" ? [`${x.name} blows in ${x.direction}`] : [])).join(", ")}, and the pairs follow`} (${s.lateral.source}).` : ""}${read.tornado ? ` Tornado loads: ${{ none: "none in this edition", not_required: "not required", required: "REQUIRED, NOT WORKED OUT", unknown: "NOT KNOWN" }[read.tornado.state]}, ${read.tornado.why}.` : ""}` },
      ...(s?.members?.length ? [{ section: "Members", note: `Design values as stated: ${[...new Set(s.members.map((m) => m.source))].join("; ")}. Checked to NDS 2018 at allowable stress.` }] : []),
      ...(s?.footings ? [{ section: "Footings", note: `Weights and soil as stated: ${s.footings.source}.` }] : []),
      ...path.notes.map((note) => ({ section: "Taken for granted", note })),
      { section: "Not covered", note: ROOF_UPLIFT_NOT_CHECKED },
    ],
    sections: [
      ...(c.chords.length ? [{ title: `Shear wall chords, overturning with the roof's uplift${c.chords.length > 10 ? ", the ten that lift most" : ""}`, headers: ["Chord", "Case", "Overturning", "Roof less dead", "Net uplift", "Hold-down", "Status"], rows: c.chords.filter((x) => x.worst.net > LEAST_N).sort((a, b) => b.worst.net - a.worst.net).slice(0, 10).map((x) => [print(x.chord), print(x.worst.name), lb(x.worst.overturning), x.worst.kind === "seismic" ? "in it" : lb(x.worst.uplift), lb(x.worst.net), x.holdDown ? lb(x.holdDown.n) : "not stated", word[x.status]]) }] : []),
      ...(c.members.length ? [{ title: "Members bent or pulled up (NDS 2018, ASD): nearest the limit, and all over it", headers: ["Check", "Worst at", "What", "Case", "Ratio", "Status"], rows: items(c.members.map(nearest).map((m) => ({ ...m, label: `${m.id}: ${m.turned} of ${m.count} turned` }))) }] : []),
      ...(c.walls.length || c.seats.length ? [{ title: "Walls and seats: panels with uplift and shear (SDPWS 2021 4.4), bottom plates, bolts, bearing", headers: ["Wall or seat", "Worst at", "What", "Case", "Ratio", "Status"], rows: items([...c.walls, ...c.seats.map((x) => ({ ...x, label: `${x.id}: ${x.turned} of ${x.count} pulled up` }))]) }] : []),
      ...(footed ? [{ title: "Footings under the uplift: the check nearest its limit, and all that don't hold", headers: ["Footing", "What", "Case", "Ratio", "Status"], rows: items(c.footings.map(nearest)).map((r) => r.filter((_, i) => i !== 1)) }] : []),
      ...[{ title: `Load path, roof to ground: ${path.complete ? "every link holds" : `${open} not resolved${short ? `, ${short} short` : ""}`}${listed.length < path.links.length ? " (with those above)" : ""}`, headers: ["Link", "On", "Case", "Demand", "Capacity", "Ratio", "Status", "By"], rows: listed.map((l) => [print(l.what), print(l.on), print(l.case || "-"), l.demand === null ? "-" : lb(l.demand), l.capacity === null ? "-" : l.basis === null ? lb(l.capacity) : `${lb(l.capacity)} ${l.basis === "asd" ? "ASD" : "LRFD"}`, share(l.ratio), word[l.status], print(l.by || "-")]) }],
      ...(more.length ? [{ title: "Also not resolved", headers: ["No.", "Item"], rows: more.slice(0, 24).map((x, i) => [String(i + 1), print(x)]) }] : []),
      { title: "Open items", headers: ["Severity", "Item"], rows: c.findings.length ? c.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "links", label: "Links not resolved or short (compared with stated values; not a design of the building)" },
  };
}
export const ROOF_UPLIFT_CHECKS_SHEET: CalcSheetTemplateRow = { id: ROOF_UPLIFT_CHECKS_SHEET_ID, label: "Roof uplift, checked to the ground", discipline: "structure", subjectKinds: ["component"], build: (model, request) => roofUpliftChecksSheet(model, request) };
export const ROOF_UPLIFT_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: ROOF_UPLIFT_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isRoofUplift(el)) return false;
    for (const dep of upliftLoadPathOf(elements, el)?.dependsOn ?? []) { const other = elements[dep]; if (other) out.add(other.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isRoofUplift(elements[id]) && ["wall", "beam", "column", "component", "part", "opening", "determination"].includes(candidate.kind),
};
