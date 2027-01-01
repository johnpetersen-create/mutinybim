// SPDX-License-Identifier: Apache-2.0
import { lengthText, quantityText, unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { printableCalcText } from "../calc-words";
import { forceSum, TRANSFER_CASES, type CaseForces, type Target } from "./transfer-engine";
import { patternedSupports } from "./transfer-patterns";
import { FLOOR_ZONE_MM, gravityTransferOf, type GravityTransferRead } from "./transfer-from-model";
import { TRANSFER_SUPPORT_KINDS } from "./transfer-checks";
import { isGravityTransfer } from "./transfer-settings";

/**
 * `struct.gravity_transfer_schedule` as a live block about a gravity transfer
 * set: the load-path schedule and its calculation report. The stated loads
 * and their sources; each loaded member's reactions; what each bearing wall,
 * header and post carries; the foundation reactions; what reaches nothing or
 * is left to another analysis; the equilibrium check; the findings and the
 * framing changes the path needs. Worked out on every read, so it follows the
 * model. Every case is listed on its own: no load combination is formed, and
 * nothing is sized.
 */

export const GRAVITY_TRANSFER_SHEET_ID = "struct.gravity_transfer_schedule";

const CASE_HEAD: Readonly<Record<(typeof TRANSFER_CASES)[number], string>> = { dead: "Dead", floor_live: "Floor live", roof_live: "Roof live", snow: "Snow", wind_down: "Wind down", wind_up: "Wind up" };
const ROWS = 60;

function targetText(t: Target): string {
  return t.kind === "missing" ? `NOTHING (${t.why})` : t.kind === "handoff" ? `${t.id} (another analysis)` : t.id;
}

/**
 * The report's tables. `memberRows` caps the member reaction rows (at most 60); with 0 the member table is left out
 * and only its count is printed, for a sheet that shows the walls, posts and foundations.
 */
export function gravityTransferReportSections(read: GravityTransferRead, units: UnitSystem, memberRows: number = ROWS) {
  const f = (n: number) => quantityText(units, "force", n);
  const cases = TRANSFER_CASES.filter((c) => [...read.result.spans.map((s) => s.applied), read.result.equilibrium.applied].some((v) => Math.abs(v[c]) > 1e-6));
  const shown = cases.length ? cases : (["dead"] as const);
  const row = (v: CaseForces) => shown.map((c) => f(v[c]));
  const heads = shown.map((c) => CASE_HEAD[c]);
  const loaded = read.result.spans.filter((s) => forceSum(s.applied) > 0 || s.pointLoads.length > 0);
  const interior = loaded.slice(0, Math.max(0, memberRows)).flatMap(s => s.between.map(m =>
    [s.label, lengthText(m.station, units), targetText(m.target), ...row(m.reaction)]));
  const eq = read.result.equilibrium;
  const patterned = patternedSupports(read.result, read.heaviest);
  const reviewed = read.review.state === "current" ? `reviewed by ${read.review.by} on ${read.review.date} (${read.review.source})` : read.review.state === "stale" ? `review by ${read.review.by} is STALE: ${read.review.changed.join(", ")} changed` : "not reviewed: every bearing is geometric only";
  return [
    { title: "Stated loads (horizontal projection)", headers: ["Load", "Stated", "Source"], rows: read.loads.map((l) => [`${l.applies} ${l.loadCase === "floor_live" ? "live" : l.loadCase.replace("_", " ")}`, quantityText(units, "area_load", l.psf, "psf"), printableCalcText(l.source)]) },
    ...(memberRows <= 0 ? [] : [{
      title: `Member reactions (${loaded.length} loaded members${loaded.length > memberRows ? `, first ${memberRows}` : ""})`,
      headers: ["Member", "Span", "On (start / end)", ...heads.map((h) => `${h} start / end`)],
      rows: loaded.slice(0, memberRows).map((s) => [s.label, lengthText(s.spanMm, units), `${targetText(s.supports[0])} / ${targetText(s.supports[1])}`, ...shown.map((c) => `${f(s.reactionA[c])} / ${f(s.reactionB[c])}`)]),
    }]),
    ...(interior.length ? [{
      title: "Interior bearing reactions", headers: ["Member", "From first bearing", "On", ...heads], rows: interior,
    }] : []),
    {
      title: "Bearing walls (what each carries down)",
      headers: ["Wall", "Point loads", ...heads],
      rows: read.result.walls.filter((w) => forceSum(w.received) > 0).map((w) => [w.label, String(w.pointLoads.length), ...row(w.received)]),
    },
    {
      title: "Headers over wall openings (jamb reactions)",
      headers: ["Wall", "Opening", "Span", ...heads.map((h) => `${h} jamb 1 / jamb 2`)],
      rows: read.result.walls.flatMap((w) => w.headers.map((h) => [w.label, h.label, lengthText(h.spanMm, units), ...shown.map((c) => `${f(h.reactions[0][c])} / ${f(h.reactions[1][c])}`)])),
    },
    ...(read.result.trusses.length ? [{
      title: "Trusses (reactions stated by their supplier)", headers: ["Truss", "Bearing", "On", ...heads],
      rows: read.result.trusses.flatMap((t) => t.bearings.map((b) => [t.label, b.id, targetText(b.target), ...row(b.load)])).slice(0, ROWS),
    }] : []),
    ...(read.result.walls.some((w) => w.packs.length) ? [{ title: "Stud packs under concentrated loads", headers: ["Wall", "Pack", "From", ...heads], rows: read.result.walls.flatMap((w) => w.packs.map((k) => [w.label, k.label, k.from.join(", "), ...row(k.load)])) }] : []),
    { title: "Posts", headers: ["Post", ...heads], rows: read.result.posts.filter((p) => forceSum(p.load) > 0).map((p) => [p.label, ...row(p.load)]) },
    ...(patterned.length ? [{
      title: "Heaviest with live load left off other spans (these don't act together)", headers: ["Support", ...heads.map((h) => `${h} all spans / heaviest`)],
      rows: patterned.slice(0, ROWS).map((p) => [p.label, ...shown.map((c) => `${f(p.full[c])} / ${f(p.heaviest[c])}`)]),
    }] : []),
    { title: "Foundation reactions", headers: ["Foundation", "From", ...heads], rows: read.result.foundations.map((x) => [x.label, x.from.slice(0, 4).join(", ") + (x.from.length > 4 ? ` +${x.from.length - 4}` : ""), ...row(x.load)]) },
    ...(read.result.handoffs.length ? [{ title: "Left to another analysis (beams and columns)", headers: ["Member", "From", ...heads], rows: read.result.handoffs.map((x) => [x.label, x.from.join(", "), ...row(x.load)]) }] : []),
    ...(read.result.missing.length ? [{ title: "Reaching NO support", headers: ["From", "Why", ...heads], rows: read.result.missing.slice(0, ROWS).map((m) => [m.from, printableCalcText(m.why), ...row(m.load)]) }] : []),
    {
      title: "Equilibrium (applied = foundations + other analyses + no support)",
      headers: ["Total", ...heads],
      rows: [["Applied", ...row(eq.applied)], ["At foundations", ...row(eq.atFoundations)], ["Other analyses", ...row(eq.handedOff)], ["No support", ...row(eq.missing)], ["Residual", ...row(eq.residual)]],
    },
    { title: "Review", headers: ["State", "Verified bearings"], rows: [[reviewed, read.review.state === "current" ? String(read.edges.filter((e) => e.basis === "verified").length) + ` of ${read.edges.length}` : `0 of ${read.edges.length}`]] },
    ...(read.result.proposals.length ? [{ title: "Framing the path needs (proposals, not applied)", headers: ["Need", "In", "Load (all cases)", "Why"], rows: read.result.proposals.slice(0, 30).map((p) => [p.kind, p.in, f(forceSum(p.load)), printableCalcText(p.reason)]) }] : []),
    ...(read.findings.length ? [{ title: "Findings", headers: ["Severity", "Finding"], rows: read.findings.slice(0, 40).map((x) => [x.severity, printableCalcText(x.message)]) }] : []),
  ];
}

function memberRowsOf(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(ROWS, Math.floor(v))) : ROWS;
}

export function gravityTransferSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isGravityTransfer(el)) return { refused: "Pick a gravity transfer set for this block." };
  const units = unitSystemOf(model);
  const read = gravityTransferOf(model.elements, el, units);
  if (!read) return { refused: "Pick a gravity transfer set for this block." };
  const state = read.complete ? (read.review.state === "current" ? "complete, reviewed" : "complete, NOT REVIEWED") : "INCOMPLETE: some load reaches no support";
  const eq = read.result.equilibrium;
  return {
    template: GRAVITY_TRANSFER_SHEET_ID,
    title: `Gravity load path ${el.id}: ${state}`,
    inputs: [
      { key: "members", label: "Loaded members", unit: "1", bind: { from: "typed", value: read.result.spans.filter((s) => forceSum(s.applied) > 0 || s.pointLoads.length > 0).length }, basis: "from the listed floor and roof framing" },
      { key: "foundations", label: "Foundations reached", unit: "1", bind: { from: "typed", value: read.result.foundations.length }, basis: "footings under the walls and posts" },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Load path only", note: "Service loads by case as the engineer stated them; no load combination, live load reduction, self-weight or capacity. Bearings are geometric unless an engineer's current review verifies them." },
      { section: "Not for construction", note: "A layout of reactions, not a design. Check every load, support and connection before relying on it." },
    ],
    sections: [
      { title: "Method", headers: ["Step", "How"], rows: [
      ["Applied", printableCalcText(`Stated area loads over each joist's and rafter's net tributary area (half way to the next member each side, less holes): total ${quantityText(units, "force", forceSum(eq.applied))} over ${read.result.spans.length} members.`)],
      ["Members", "Each member is a simple span between its two bearings, by statics, or continuous over its supports where the framing runs it over them, by the stiffness method for one section on supports that don't settle. Plies of a built-up member are one member."],
      ["Walls", `A wall takes each reaction at its station; over an opening the header spans jamb to jamb (lever rule); each load passes straight down to the wall, floor member, footing or other member under it (within ${lengthText(FLOOR_ZONE_MM, units)} below).`],
      ["Check", printableCalcText(`Residual (applied less what reaches a foundation, another analysis or no support): ${quantityText(units, "force", forceSum(eq.residual))}.`)],
      ] },
      ...gravityTransferReportSections(read, units, memberRowsOf(request.options?.memberRows)),
    ],
    result: { key: "foundations", label: "Foundations reached (a load path, not a design)" },
  };
}

export const GRAVITY_TRANSFER_SHEET: CalcSheetTemplateRow = {
  id: GRAVITY_TRANSFER_SHEET_ID,
  label: "Gravity load path schedule and calculation report (not a design)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => gravityTransferSheetSpec(model, request),
};

/** The schedule follows the framing, the walls, openings, posts and footings on the path, and other transfer sets. */
export const GRAVITY_TRANSFER_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: GRAVITY_TRANSFER_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isGravityTransfer(el)) return false;
    out.add(el.id);
    for (const dep of gravityTransferOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  // A wall, beam, column, post or footing put under a load that reached nothing, or nearer than what carries it now: the path finds them by place.
  couldRead(elements, id, candidate) {
    const el = elements[id];
    return !!el && isGravityTransfer(el) && TRANSFER_SUPPORT_KINDS.includes(candidate.kind);
  },
};
