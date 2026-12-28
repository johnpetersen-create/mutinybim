// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ClassPlanGraphicsRow, type ClassSolidsRow, type ModelState, type PlanGraphic, type SectionGraphic, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { isWoodPanels, WOOD_PANELS_CLASS } from "./panel-settings";
import { WOOD_PANELS_NOT_COVERED, woodPanelsOf, type PanelledFace, type WoodPanelsRead } from "./panels-from-model";

/** Panels on the drawings: joints and cuts on a framing plan for floors and roofs, and on an elevation for walls. No body in 3D: the wall, floor or roof already is one. */
export const WOOD_PANELS_BODY: ClassSolidsRow = { classId: WOOD_PANELS_CLASS, label: "Panel layout", solids: () => [] };

const LABEL_MM = 1.7;
/** A label is left off a piece it would not fit in. */
const fits = (p: { readonly min: Vec2; readonly max: Vec2 }, words: string, scale: number) => p.max.x - p.min.x > words.length * LABEL_MM * 0.75 * scale && p.max.y - p.min.y > LABEL_MM * 1.5 * scale;
function centreOf(p: PanelledFace["layout"]["panels"][number]): Vec2 {
  const big = [...p.parts].sort((a, b) => Math.hypot((b[2]?.x ?? 0) - (b[0]?.x ?? 0), (b[2]?.y ?? 0) - (b[0]?.y ?? 0)) - Math.hypot((a[2]?.x ?? 0) - (a[0]?.x ?? 0), (a[2]?.y ?? 0) - (a[0]?.y ?? 0)))[0] ?? [];
  return { x: big.reduce((n, q) => n + q.x / big.length, 0), y: big.reduce((n, q) => n + q.y / big.length, 0) };
}
/** Each fastener where it goes, at fine detail: a cross at a panel's edge, a cross in a ring round the face, a dot over the framing between. */
const NAIL_MM = 0.55;
function nailMarks(f: PanelledFace, to: (p: Vec2) => Vec2, scale: number): PlanGraphic[] {
  const r = NAIL_MM * scale, line = (p: Vec2, dx: number, dy: number): PlanGraphic => ({ form: "line", a: { x: p.x - dx, y: p.y - dy }, b: { x: p.x + dx, y: p.y + dy }, pen: "thin" });
  const cross = (q: Vec2) => { const p = to(q); return [line(p, r, r), line(p, r, -r)]; };
  const ring = (q: Vec2, radiusMm: number): PlanGraphic => ({ form: "arc", center: to(q), radiusMm, startDeg: 0, sweepDeg: 360, pen: "thin" });
  return f.layout.panels.flatMap((p) => [...p.nails.edge.flatMap(cross), ...p.nails.boundary.flatMap((q) => [...cross(q), ring(q, r * 1.4)]), ...p.nails.field.map((q) => ring(q, r * 0.6))]);
}
function draw(f: PanelledFace, to: (p: Vec2) => Vec2, scale: number, nails: boolean): PlanGraphic[] {
  const out: PlanGraphic[] = nails ? nailMarks(f, to, scale) : [];
  for (const p of f.layout.panels) {
    // A joint belongs to both panels: drawn once, by the one whose edge runs the positive way.
    for (const e of p.edges) if (e.kind !== "joint" || e.b.x - e.a.x > 0.01 || (Math.abs(e.b.x - e.a.x) <= 0.01 && e.b.y > e.a.y)) out.push({ form: "line", a: to(e.a), b: to(e.b), pen: "medium", ...(e.kind === "joint" && e.heldMm < Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) - 1 ? { dash: "dashed" } : {}) });
    if (fits(p, p.key, scale)) out.push({ form: "text", at: to(centreOf(p)), text: p.key, heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle" });
  }
  return out;
}

export const WOOD_PANELS_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: WOOD_PANELS_CLASS, label: "Panel layout",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    return (woodPanelsOf(ctx.elements, el, ctx.unitSystem ?? "imperial")?.faces ?? []).filter((f) => f.kind !== "wall" && f.levelId === ctx.levelId).flatMap((f) => draw(f, (p) => f.place(p), ctx.scale, ctx.detail === "fine"));
  },
  onLevels: (el, elements) => [...new Set((woodPanelsOf(elements, el)?.faces ?? []).flatMap((f) => (f.kind !== "wall" && f.levelId ? [f.levelId] : [])))],
  /** An elevation or section looking at a sheathed wall face, from the side it is on. */
  sectionGraphics(el, ctx) {
    const out: SectionGraphic[] = [];
    if (ctx.detail === "coarse") return out;
    for (const f of woodPanelsOf(ctx.elements, el, ctx.unitSystem ?? "imperial")?.faces ?? []) {
      if (f.kind !== "wall") continue;
      const wall = ctx.elements[f.host];
      if (wall?.kind !== "wall") continue;
      const rel = (p: Vec2) => { const q = f.place(p); return { u: (q.x - ctx.cutStart.x) * ctx.axis.x + (q.y - ctx.cutStart.y) * ctx.axis.y, d: (q.x - ctx.cutStart.x) * ctx.look.x + (q.y - ctx.cutStart.y) * ctx.look.y, z: q.z }; };
      const o = rel({ x: 0, y: 0 }), e = rel({ x: 1000, y: 0 });
      // Seen face on, within the view's depth, and from its own side.
      if (Math.abs(o.d - e.d) > 20) continue;
      const mid = { x: ((wall.start.x + wall.end.x) / 2 - ctx.cutStart.x) * ctx.look.x + ((wall.start.y + wall.end.y) / 2 - ctx.cutStart.y) * ctx.look.y };
      if (o.d > mid.x || o.d < 0 || o.d > ctx.depthMm) continue;
      const depthMm = o.d - wall.thickness - 5;
      for (const graphic of draw(f, (p) => { const r = rel(p); return { x: r.u, y: r.z }; }, ctx.scale, ctx.detail === "fine")) out.push({ graphic, depthMm });
    }
    return out;
  },
};

export const WOOD_PANELS_SHEET_ID = "struct.wood_panel_schedule";
const CUT_ROWS = 40;
const area = (mm2: number, units: UnitSystem) => (units === "metric" ? `${(mm2 / 1e6).toFixed(1)} m2` : `${(mm2 / 92903.04).toFixed(0)} sq ft`);
/** The nailing alone: what is stated for each use, and the count on each panel, beside a fine-detail view that draws it. */
function fastenerSheet(r: WoodPanelsRead, units: UnitSystem): CalcSheetSpec {
  const spacing = (n: number | undefined) => (n === undefined ? "as edges" : lengthText(n * 25.4, units));
  const panels = r.faces.flatMap((f) => f.layout.panels.map((p) => ({ f, p })));
  const all = r.nails.reduce((n, x) => n + x.edge + x.boundary + x.field, 0);
  const open = r.findings.filter((x) => x.severity !== "info");
  return {
    template: WOOD_PANELS_SHEET_ID, title: `Panel nailing: ${r.complete ? "every use stated" : "INCOMPLETE"}`,
    inputs: [{ key: "nails", label: "Fasteners through panels", unit: "1", bind: { from: "typed", value: all }, basis: "each one drawn and counted where its line is on framing" }], lookups: [], steps: [], checks: [],
    citations: [{ section: "Fasteners", note: "Sizes and spacings are the ones stated. Whether they are enough is the shear wall's or diaphragm's own check." }],
    sections: [
      { title: "Stated", headers: ["For", "Fastener", "Panel edges", "Round the face", "Between"], rows: (r.settings?.applications ?? []).map((a) => [print(a.id), a.nailing ? print(a.nailing.fastener) : "NOT STATED", a.nailing ? spacing(a.nailing.edgeIn) : "-", a.nailing ? spacing(a.nailing.boundaryIn) : "-", a.nailing ? spacing(a.nailing.fieldIn) : "-"]) },
      { title: "On each panel", headers: ["Panel", "Edges", "Round the face", "Between", "All"], rows: [...panels.slice(0, CUT_ROWS).map(({ f, p }) => [print(`${f.host}: ${p.key}`), String(p.nails.edge.length), String(p.nails.boundary.length), String(p.nails.field.length), String(p.nails.edge.length + p.nails.boundary.length + p.nails.field.length)]), ...(panels.length > CUT_ROWS ? [["...", "", "", `${panels.length - CUT_ROWS} more panels`, ""]] : [])] },
      { title: "Open items", headers: ["Severity", "Item"], rows: open.length ? open.slice(0, 12).map((x) => [x.severity, print(x.message)]) : [["-", "none"]] },
    ],
    result: { key: "nails", label: "Fasteners through panels (a count to check, not a design)" },
  };
}
export function woodPanelsSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const r = el ? woodPanelsOf(model.elements, el, units) : null;
  if (!r) return { refused: "Pick a panel layout for this block." };
  const len = (mm: number) => lengthText(mm, units);
  const sheets = r.buy.flatMap((b, k) => b.cut.map((c, i) => ({ b, c, n: `${r.buy.length > 1 ? `${k + 1}-` : ""}${i + 1}` }))).filter((x) => x.c.pieces.length > 1 || x.c.offcuts.length > 0);
  if (request.options?.show === "fasteners") return fastenerSheet(r, units);
  return {
    template: WOOD_PANELS_SHEET_ID, title: `Panel layout and cutting plan: ${r.complete ? "every face stated" : "INCOMPLETE"}`,
    inputs: [{ key: "panels", label: "Panels to buy", unit: "1", bind: { from: "typed", value: r.buy.reduce((n, b) => n + b.sheets + b.spare, 0) }, basis: "layout below, spare included" }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "How it is laid", note: "Each panel is the part of a face its place on the grid covers. Openings, rakes and corners cut it. A piece keeps its strength axis when it is cut." },
      { section: "Fasteners", note: "Counted one by one where the nail line is on framing. An edge with no framing behind it gets none and is listed as open." },
      { section: "Not covered", note: WOOD_PANELS_NOT_COVERED },
    ],
    sections: [
      { title: "To buy", headers: ["Panel", "Size", "Pieces", "Uncut", "Net area", "Buy", "Spare", "Never under"], rows: r.buy.length ? r.buy.map((b) => [print([b.panel.name, b.panel.grade, b.panel.treatment].filter(Boolean).join(", ")), `${len(b.panel.thicknessIn * 25.4)} x ${len(b.panel.widthIn * 25.4)} x ${len(b.panel.lengthIn * 25.4)}`, String(b.pieces), String(b.whole), area(b.netMm2, units), String(b.sheets + b.spare), String(b.spare), String(b.least)]) : [["-", "", "", "", "", "", "", ""]] },
      { title: "Faces", headers: ["On", "Face", "Gross", "Net", "Pieces"], rows: r.faces.map((f) => [print(f.host), f.kind === "wall" ? `${f.application.face} (${f.side})` : f.side, area(f.layout.grossMm2, units), area(f.layout.netMm2, units), String(f.layout.panels.length)]) },
      { title: "Fasteners", headers: ["For", "Fastener", "Panel edges", "Boundary", "Field", "All"], rows: r.nails.length ? r.nails.map((n) => [print(n.application), print(n.fastener), String(n.edge), String(n.boundary), String(n.field), String(n.edge + n.boundary + n.field)]) : [["-", "NOT STATED", "", "", "", ""]] },
      { title: "Cut panels", headers: ["No.", "Pieces: along the strength axis x across", "Largest offcut"], rows: sheets.length ? [...sheets.slice(0, CUT_ROWS).map(({ c, n }) => [n, print(c.pieces.map((p) => `${p.key.split("/").slice(1).join(" ")}: ${len(p.lengthMm)} x ${len(p.widthMm)}`).join("; ")), c.offcuts[0] ? `${len(c.offcuts[0].lengthMm)} x ${len(c.offcuts[0].widthMm)}` : "none"]), ...(sheets.length > CUT_ROWS ? [["...", `${sheets.length - CUT_ROWS} more: structural.woodPanelsOf lists all`, ""]] : [])] : [["-", "every panel is whole", ""]] },
      { title: "Open items", headers: ["Severity", "Item"], rows: r.findings.length ? r.findings.slice(0, 20).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "panels", label: "Panels to buy (a layout to check, not a design)" },
  };
}
export const WOOD_PANELS_SHEET: CalcSheetTemplateRow = { id: WOOD_PANELS_SHEET_ID, label: "Panel layout and cutting plan", discipline: "structure", subjectKinds: ["component"], build: (model, request) => woodPanelsSheet(model, request) };
const READS = ["wall", "slab", "architecture.roof", "beam", "component", "part", "part_type", "opening"];
export const WOOD_PANELS_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WOOD_PANELS_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWoodPanels(el)) return false;
    for (const d of woodPanelsOf(elements, el)?.dependsOn ?? []) { const e = elements[d]; if (e) out.add(e.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isWoodPanels(elements[id]) && READS.includes(candidate.kind),
};

export const WOOD_PANELS_RULE_ID = "struct.wood_panels_open";
export const woodPanelsRule = (pack: string): RuleDef => ({
  id: WOOD_PANELS_RULE_ID, version: 1, pack, severity: "warning",
  title: "Panel layout left open: a joint or edge with no framing behind it, no fasteners stated, a narrow piece, or a face laid twice",
  scope: "element", kinds: ["component"], reads: READS as RuleDef["reads"],
  dependencyIds: (model, el) => woodPanelsOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [],
  limits: `Lays panels at their nominal size on the framing as it is now. Not covered: ${WOOD_PANELS_NOT_COVERED}`,
  run(ctx: RuleContext, el) {
    if (!isWoodPanels(el)) return;
    const elements = ctx.model.elements;
    const read: WoodPanelsRead | null = woodPanelsOf(elements, el, unitSystemOf(ctx.model));
    const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    for (const f of read?.findings ?? []) {
      if (f.severity === "info") continue;
      ctx.emit({
        rule: WOOD_PANELS_RULE_ID, severity: "warning", subject: `${f.code}:${f.message}`, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
        at: { level: home?.levelId ?? "", x_ft: (home?.position.x ?? 0) / 304.8, y_ft: (home?.position.y ?? 0) / 304.8, z_ft: 0 },
        fix: { tool: "bim_run_script", hint: "Read it with structural.woodPanelsOf, then change the layout with structural.woodPanels or the framing" },
      });
    }
  },
});
