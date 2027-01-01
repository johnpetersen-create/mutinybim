// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, lengthText, levelOf, unitSystemOf, type ClassPlanGraphicsRow, type ClassSolidsRow, type ModelState, type PlanGraphic, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { WOOD_FABRICATION_NOT_COVERED, woodFabricationOf, type FabricatedPiece, type HolePlace, type WoodFabricationRead } from "./fabrication-from-model";
import { isWoodFabrication, WOOD_FABRICATION_CLASS } from "./fabrication-settings";
import { DESIGN_LABELS, REVISION_LABELS } from "./fabrication-labels";
import { WOOD_SCHEDULE_KINDS, WOOD_SCHEDULE_LABELS, woodSchedulesOf } from "./schedules";
import { backingWords, endWords, seatWords } from "./piece-words";

/** No body: the framing it lists already has one. */
export const WOOD_FABRICATION_BODY: ClassSolidsRow = { classId: WOOD_FABRICATION_CLASS, label: "Wood piece list", solids: () => [] };
const words = (role: string) => role.replace(/_/g, " ");

const TEXT_MM = 2;
const LINE_MM = 3.1;
/** Paper width one letter takes at that height, on the wide side. */
const LETTER_MM = 1.35;
const GAP_MM = 10;
const DEFAULT_WIDTH_IN = 15;

function wrap(text: string, letters: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of text.split(" ")) {
    if (line && line.length + 1 + w.length > letters) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  return line ? [...out, line] : out;
}
const shaped = (p: FabricatedPiece) => p.cuts.seats.length > 0 || p.cuts.ends.some((e) => e.kind !== "square");
/** What is drawn: the roles asked for, or every piece a square cut doesn't finish. */
export const drawnPieces = (r: WoodFabricationRead): readonly FabricatedPiece[] => { const roles = r.settings?.draw?.roles; return r.pieces.filter((p) => (roles ? roles.includes(p.role) : shaped(p))); };

/** One piece: its side, its top edge where the saw tilts, its length, and its cuts in words. `x`, `y` is its top left; returns how much paper it takes down, in mm. */
function drawPiece(out: PlanGraphic[], p: FabricatedPiece, at: Vec2, scale: number, cellMm: number, units: UnitSystem): number {
  const c = p.cuts;
  const lo = Math.min(...c.side.map((q) => q.x));
  const hi = Math.max(...c.side.map((q) => q.x));
  let down = 0;
  const y = () => at.y - down * scale;
  const text = (t: string, bold = false) => { for (const l of wrap(t, Math.floor(cellMm / LETTER_MM))) { down += LINE_MM; out.push({ form: "text", at: { x: at.x, y: y() }, text: l, heightMm: TEXT_MM, rotationDeg: 0, anchor: "start", ...(bold ? { bold } : {}) }); } };
  text(`${p.mark}: ${p.count} of ${p.assembly ? `${p.size} (ply of ${p.assembly})` : p.size} ${words(p.role)}`, true);
  down += 2;
  const top = y();
  const put = (q: Vec2): Vec2 => ({ x: at.x + q.x - lo, y: top + q.y });
  out.push({ form: "polyline", points: c.side.map(put), closed: true, pen: "medium" });
  // A tilted end shows the other edge of its cut behind the near face.
  for (const i of [0, 1] as const) {
    const e = c.ends[i];
    if (e.tiltDeg < 0.05) continue;
    for (const t of [-c.widthMm / 2, c.widthMm / 2]) {
      const s = (h: number) => { const v = e.planes.map((q) => q.s - (q.nh * (h - q.h) + q.nt * (t - q.t)) / q.ns); return i === 0 ? Math.max(...v) : Math.min(...v); };
      const [a, b] = [put({ x: s(0), y: 0 }), put({ x: s(-c.depthMm), y: -c.depthMm })];
      if (Math.abs(a.x - put({ x: i === 0 ? lo : hi, y: 0 }).x) > 1) out.push({ form: "line", a, b, pen: "thin" });
    }
  }
  down += c.depthMm / scale + 1.5;
  if (c.ends.some((e) => e.tiltDeg >= 0.05)) {
    const mid = y() - c.widthMm / 2;
    out.push({ form: "polyline", points: c.edge.map((q) => ({ x: at.x + q.x - lo, y: mid + q.y })), closed: true, pen: "thin" });
    down += c.widthMm / scale + 1.5;
  }
  // Its length, tip to tip along the edge that has both.
  const dim = y() - 1.5 * scale;
  const [x0, x1] = [at.x, at.x + c.stickMm];
  out.push({ form: "line", a: { x: x0, y: dim }, b: { x: x1, y: dim }, pen: "thin" });
  for (const x of [x0, x1]) out.push({ form: "line", a: { x: x - 0.7 * scale, y: dim - 0.7 * scale }, b: { x: x + 0.7 * scale, y: dim + 0.7 * scale }, pen: "medium" });
  down += 2.2;
  text(`Cut from ${lengthText(c.stickMm, units, { round: "up" })}. Longest edge ${lengthText(c.longMm, units)}.`);
  if (c.ends.some((e) => e.kind !== "square")) text(`First end: ${endWords(c.ends[0], true)}. Last end: ${endWords(c.ends[1], false)}.`);
  for (const s of seatWords(c, units)) text(s);
  const back = backingWords(c, units);
  if (back) text(back);
  if (p.hardware.length) text(`Hardware: ${p.hardware.join(", ")}.`);
  const drilled = new Set(p.holes.map((h) => `${h.set}|${h.member}`)).size;
  if (drilled) text(`Holes or notches in ${drilled} of ${p.count}: see the list.`, true);
  if (p.revision !== "issued" && p.revision !== "not_issued") text(`${REVISION_LABELS[p.revision]} since the last issue.`, true);
  return down;
}

export const WOOD_FABRICATION_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: WOOD_FABRICATION_CLASS, label: "Wood piece drawings",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse" || el.kind !== "component" || el.placement?.kind !== "point") return [];
    const units = ctx.unitSystem ?? "imperial";
    const r = woodFabricationOf(ctx.elements, el, units);
    if (!r) return [];
    const list = drawnPieces(r);
    const out: PlanGraphic[] = [];
    const paper = (r.settings?.draw?.widthIn ?? DEFAULT_WIDTH_IN) * 25.4;
    const widest = Math.max(1, ...list.map((p) => p.cuts.stickMm)) / ctx.scale;
    const columns = Math.max(1, Math.floor((paper + GAP_MM) / (Math.max(widest, 70) + GAP_MM)));
    const cell = (paper + GAP_MM) / columns - GAP_MM;
    const o = el.placement.position;
    // Each goes in the column that is shortest so far.
    const used = Array.from({ length: columns }, () => 0);
    for (const p of list) {
      const k = used.indexOf(Math.min(...used));
      const y = used[k] ?? 0;
      used[k] = y + drawPiece(out, p, { x: o.x + k * (cell + GAP_MM) * ctx.scale, y: o.y - y * ctx.scale }, ctx.scale, cell, units) + 6;
    }
    return out;
  },
  onLevels: (el, elements) => { const level = levelOf(elements, el); return level ? [level.id] : []; },
};

const holeWords = (h: HolePlace, len: (mm: number) => string): string =>
  h.shape === "cut_through" ? "cuts it through" : h.shape === "hole" ? (h.diameterMm !== null ? `${len(h.diameterMm)} round hole` : `${len(h.lengthMm)} by ${len(h.heightMm)} hole`) : `notch ${len(h.heightMm)} deep, ${len(h.lengthMm)} long`;

export const WOOD_FABRICATION_SHEET_ID = "struct.wood_fabrication_schedule";
const REFUSED = "Pick a wood piece list for this block.";
export function woodFabricationSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const r = el ? woodFabricationOf(model.elements, el, units) : null;
  if (!r) return { refused: REFUSED };
  const len = (mm: number) => lengthText(mm, units);
  const fine = (mm: number) => fineLengthText(mm, units);
  const holes = r.pieces.flatMap((p) => p.holes.map((h) => ({ p, h })));
  const cut = r.pieces.filter(shaped);
  // One sheet may show the list and the cuts as two blocks: `{ show: "list" }` and `{ show: "cuts" }`. `{ show: "holes" }` gives the holes alone.
  const show = request.options?.show;
  const cuts = ["Ends not cut square", "Seats", "Hips: top edge"];
  return {
    template: WOOD_FABRICATION_SHEET_ID,
    title: `Wood pieces to cut: ${!r.complete ? "INCOMPLETE" : r.stale ? `CHANGED SINCE REVISION ${r.issued?.revision ?? ""}` : r.issued ? `as issued, revision ${r.issued.revision}` : "not issued"}`,
    inputs: [{ key: "pieces", label: "Pieces", unit: "1", bind: { from: "typed", value: r.pieces.reduce((n, p) => n + p.count, 0) }, basis: `${r.pieces.length} marks` }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "How it is worked out", note: "Lengths and angles follow the framing. Marks group like saw cuts. Check service holes and notches by member." },
      { section: "Lengths", note: "Cut from is the shortest square-ended stick that holds the piece, sloped and angled ends included." },
      { section: "Not covered", note: WOOD_FABRICATION_NOT_COVERED },
    ],
    sections: [
      { title: "Pieces", headers: ["Mark", "No.", "Size", "For", "Cut from", "Wood", "Design", "Revision"], rows: r.pieces.length ? r.pieces.map((p) => [p.mark, String(p.count), p.size, `${words(p.role)}${p.assembly ? `, ply of ${p.assembly}` : ""}`, lengthText(p.cuts.stickMm, units, { round: "up" }), print(p.wood ?? "NOT STATED"), DESIGN_LABELS[p.design], REVISION_LABELS[p.revision]]) : [["-", "", "", "none", "", "", "", ""]] },
      { title: "Ends not cut square", headers: ["Mark", "First end", "Last end"], rows: cut.length ? cut.map((p) => [p.mark, endWords(p.cuts.ends[0], true), endWords(p.cuts.ends[1], false)]) : [["-", "none", ""]] },
      { title: "Seats", headers: ["Mark", "On", "Along", "Seat", "Heel", "Left over it"], rows: r.pieces.flatMap((p) => p.cuts.seats.map((s) => [p.mark, print(s.on), len(s.atMm), len(s.seatMm), len(s.heelMm), len(s.overSquareMm)])) },
      ...(r.pieces.some((p) => p.cuts.backing) ? [{ title: "Hips: top edge", headers: ["Mark", "Cut"], rows: r.pieces.flatMap((p) => { const b = backingWords(p.cuts, units); return b ? [[p.mark, b]] : []; }) }] : []),
      { title: "Hardware and nailing", headers: ["Mark", "Hardware", "Joints in the schedule"], rows: r.pieces.filter((p) => p.hardware.length + p.nailing.length).map((p) => [p.mark, print(p.hardware.join(", ") || "-"), print(p.nailing.join(", ") || "-")]) },
      ...(holes.length ? [{ title: holes.length > 60 ? `Holes and notches for services, the first 60 of ${holes.length}` : "Holes and notches for services", headers: ["Mark", "Member", "Service", "Cut", "To its middle", "Across", "Allowed"], rows: holes.slice(0, 60).map(({ p, h }) => [p.mark, print(h.member), print(h.service), h.place ? holeWords(h.place, fine) : "not through it", h.place ? `${fine(h.place.alongMm)} from its ${h.place.fromEnd} end` : "-", h.place ? `${fine(h.place.upMm)} from its ${h.place.fromEdge} edge` : "-", words(h.class)]) }] : []),
      ...(r.trusses.length ? [{ title: "Trusses, by their supplier", headers: ["Mark", "No.", "Span", "Plies", "Supplier and drawing"], rows: r.trusses.map((t) => [print(t.mark), String(t.count), len(t.spanMm), String(t.plies), print(t.supplier ?? "NOT STATED")]) }] : []),
      ...(r.gone.length ? [{ title: "Issued and no longer used", headers: ["Mark", "No."], rows: r.gone.map((g) => [g.mark, String(g.count)]) }] : []),
      { title: "Open items", headers: ["Severity", "Item"], rows: r.findings.length ? r.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ].filter((s) => s.rows.length > 0 && (show === "list" ? !cuts.includes(s.title) : show === "cuts" ? cuts.includes(s.title) : show === "holes" ? s.title.startsWith("Holes") : true)),
    result: { key: "pieces", label: "Pieces (a list to check, not an approval to cut)" },
  };
}
export const WOOD_FABRICATION_SHEET: CalcSheetTemplateRow = { id: WOOD_FABRICATION_SHEET_ID, label: "Wood pieces to cut: marks, lengths, saw angles, seats and hardware", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodFabricationSheet(model, request) };

export const WOOD_SCHEDULES_SHEET_ID = "struct.wood_schedules";
export function woodSchedulesSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const r = el ? woodSchedulesOf(model.elements, el, unitSystemOf(model)) : null;
  if (!r) return { refused: REFUSED };
  // `{ kinds: ["member"] }` shows some of the schedules, to lay the register out in columns.
  const kinds = Array.isArray(request.options?.kinds) ? WOOD_SCHEDULE_KINDS.filter((k) => (request.options?.kinds as readonly unknown[]).includes(k)) : WOOD_SCHEDULE_KINDS;
  const shown = r.rows.filter((x) => kinds.includes(x.kind)), none = r.none.filter((k) => kinds.includes(k));
  return {
    template: WOOD_SCHEDULES_SHEET_ID, title: `Wood schedules: ${r.rows.length} rows read from the model`,
    inputs: [{ key: "rows", label: "Rows", unit: "1", bind: { from: "typed", value: shown.length }, basis: "read from the sets that own them" }], lookups: [], steps: [], checks: [],
    citations: [{ section: "How it is worked out", note: "Every row is read from the set that owns it. CHANGED means the model moved on since that was recorded." }, ...(none.length ? [{ section: "Nothing in the model for", note: none.map((k) => WOOD_SCHEDULE_LABELS[k].toLowerCase()).join(", ") }] : [])],
    sections: kinds.flatMap((k) => {
      const rows = shown.filter((x) => x.kind === k);
      return rows.length ? [{ title: WOOD_SCHEDULE_LABELS[k], headers: ["ID", "No.", "Size", "Source", "Design", "Revision"], rows: rows.map((x) => [print(x.id), String(x.quantity), print(x.size), print(x.source), print(x.design), print(x.revision)]) }] : [];
    }),
    result: { key: "rows", label: "Rows (a register, not an approval)" },
  };
}
export const WOOD_SCHEDULES_SHEET: CalcSheetTemplateRow = { id: WOOD_SCHEDULES_SHEET_ID, label: "Wood schedules: members, trusses, connections, anchors, walls, sheathing, fire blocking and services in one register", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodSchedulesSheet(model, request) };

const READS = ["wall", "slab", "beam", "column", "architecture.roof", "architecture.stair", "ceiling", "component", "opening", "part", "part_type", "determination", "struct.wood_design_record", "run_segment", "run_fitting"];
export const WOOD_FABRICATION_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_FABRICATION_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWoodFabrication(el)) return false;
    for (const d of woodFabricationOf(elements, el)?.dependsOn ?? []) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodFabrication(elements[id]) && READS.includes(candidate.kind),
};

export const WOOD_SCHEDULES_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_SCHEDULES_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWoodFabrication(el)) return false;
    for (const d of woodSchedulesOf(elements, el)?.dependsOn ?? []) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodFabrication(elements[id]) && READS.includes(candidate.kind),
};

export const WOOD_FABRICATION_RULE_ID = "struct.wood_fabrication_open";
export const woodFabricationRule = (pack: string): RuleDef => ({
  id: WOOD_FABRICATION_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood piece list out of date or not ready to cut: the framing changed since it was issued, a design fails, or a service cuts a piece",
  scope: "element", kinds: ["component"], reads: READS as RuleDef["reads"],
  dependencyIds: (model, el) => woodFabricationOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [],
  limits: `Compares the list with the framing as it is now. Not covered: ${WOOD_FABRICATION_NOT_COVERED}`,
  run(ctx: RuleContext, el) {
    if (!isWoodFabrication(el)) return;
    const elements = ctx.model.elements;
    const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    for (const f of woodFabricationOf(elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
      if (f.severity === "info") continue;
      ctx.emit({
        rule: WOOD_FABRICATION_RULE_ID, severity: "warning", subject: `${f.code}:${f.message}`, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
        at: { level: home?.levelId ?? "", x_ft: (home?.position.x ?? 0) / 304.8, y_ft: (home?.position.y ?? 0) / 304.8, z_ft: 0 },
        fix: { tool: "bim_run_script", hint: "Read it with structural.woodPiecesOf, then finish the framing or issue it again with structural.issueWoodPieces" },
      });
    }
  },
});
