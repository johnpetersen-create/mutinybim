// SPDX-License-Identifier: Apache-2.0
import { isCodeRecordOf } from "../code-record";
import { lengthText, unitSystemOf, type ClassPlanGraphicsRow, type ClassSolidsRow, type ModelState, type PlanGraphic, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import type { LateralDirection } from "../lateral/lateral-geometry";
import { feetIn } from "../feet-text";
import type { Factor } from "./bracing-rules";
import { wallBracingOf } from "./wall-bracing-from-model";
import { BRACING_METHODS, isWallBracing, WALL_BRACING_CLASS } from "./wall-bracing-settings";

/** Braced wall lines on their story's plan: each line dash-dot with its name, each counted panel heavy with its method and length. No body in 3D: the panels are the walls. */
export const WALL_BRACING_BODY: ClassSolidsRow = { classId: WALL_BRACING_CLASS, label: "Wall bracing", solids: () => [] };
const FT = 304.8;
const LABEL_MM = 2;
export const WALL_BRACING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: WALL_BRACING_CLASS, label: "Wall bracing",
  planGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : wallBracingOf(ctx.elements, el);
    const units: UnitSystem = ctx.unitSystem ?? "imperial";
    const out: PlanGraphic[] = [];
    const text = (at: Vec2, words: string, bold = false) => out.push({ form: "text", at, text: print(words), heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle", bold });
    for (const l of read?.lines ?? []) {
      if (l.levelId !== ctx.levelId) continue;
      const p = (dir: LateralDirection, t: number, v: number): Vec2 => (dir === "x" ? { x: t, y: v } : { x: v, y: t });
      const past = 2 * FT;
      out.push({ form: "line", a: p(l.dir, l.from - past, l.at), b: p(l.dir, l.to + past, l.at), pen: "thin", dash: "12 3 2 3" });
      text(p(l.dir, l.from - past - 1.5 * FT, l.at), `BWL ${l.id}`, true);
      for (const s of l.panels) {
        if (!s.counted) continue;
        out.push({ form: "line", a: s.a, b: s.b, pen: "wide" });
        const mid = p(l.dir, (s.t0 + s.t1) / 2, (l.dir === "x" ? (s.a.y + s.b.y) / 2 : (s.a.x + s.b.x) / 2) + 1.4 * FT);
        text(mid, `${s.method} ${lengthText(s.lengthMm, units)}`);
      }
    }
    return out;
  },
};

export const WALL_BRACING_SHEET_ID = "struct.wall_bracing_schedule";
const factorsText = (f: readonly Factor[], units: UnitSystem) => print(feetIn(f.filter((x) => x.factor !== 1).map((x) => `${x.what} ${Math.round(x.factor * 1000) / 1000}`).join("; ") || "1.0", units));
export function wallBracingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const read = el && isWallBracing(el) ? wallBracingOf(model.elements, el, unitSystemOf(model)) : null;
  if (!el || !read) return { refused: "Pick a wall bracing set for this block." };
  const units = unitSystemOf(model);
  const ft = (v: number | null) => (v === null ? "-" : lengthText(v * FT, units));
  const b = read.settings.basis;
  const levelName = (id: string) => { const l = model.elements[id]; return l?.kind === "level" ? l.name : id; };
  const open = read.lines.filter((l) => l.status !== "ok").length;
  const worst = Math.max(0, ...read.lines.map((l) => (l.requiredFt === null ? 0 : l.requiredFt / Math.max(l.providedFt, 0.001))));
  return {
    template: WALL_BRACING_SHEET_ID, title: `Wall bracing ${el.id}: ${!read.record.ok ? "NOT WORKED OUT" : open || !read.complete ? `${open} LINES SHORT OR NOT WORKED OUT` : "every line has the length needed"}`,
    inputs: [{ key: "worst", label: "Greatest length needed / provided", unit: "1", bind: { from: "typed", value: Math.round(worst * 1000) / 1000 }, basis: "over every line with a length" }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "IRC 2021 R602.10.1 to R602.10.5", note: "Line spacing, panel locations, least lengths and the adjustment factors of Tables R602.10.3(2) and (4)." },
      { section: "Tables R602.10.3(1) and (3)", note: "Lengths before adjustment are the engineer's reading, with its source below. They are not checked against the tables." },
      { section: "Not covered", note: "Portal frames and alternate panels (R602.10.6), veneer above the first story, cripple walls (R602.10.10), panel connections and supports (R602.10.8, R602.10.9)." },
    ],
    sections: [
      { title: "Basis (stated)", headers: ["Item", "Value", "Source"], rows: [
        ["Code of Record", print(read.record.ok ? `IRC ${read.record.record.edition}` : "NOT CONFIRMED"), print(read.record.ok ? read.record.record.source : read.record.reason)],
        ["Dwelling", b?.dwelling.kind ?? "NOT STATED", print(b?.dwelling.source ?? "-")],
        ["Wind", b ? `${b.wind.mph} mph, exposure ${b.wind.exposure}` : "NOT STATED", print(b?.wind.source ?? "-")],
        ["Seismic Design Category", b?.seismic.sdc ?? "NOT STATED", print(b?.seismic.source ?? "-")],
        ["Uplift load path", print(b?.upliftPath?.text ?? "NOT STATED"), print(b?.upliftPath?.source ?? "-")],
      ] },
      { title: "Braced wall lines", headers: ["Line", "Story", "Length", "Spacing", "Needed", "Governs", "Provided", "Status"], rows: read.lines.map((l) => [l.id, print(levelName(l.levelId)), lengthText(l.to - l.from, units), l.spacingMm === null ? "-" : lengthText(l.spacingMm, units), ft(l.requiredFt), l.governs ?? "-", ft(l.providedFt), l.status === "ok" ? "OK" : l.status === "short" ? "SHORT" : "NOT WORKED OUT"]) },
      { title: "Length before adjustment, and factors", headers: ["Line", "Table", "Read as", "Factors other than 1", "Adjusted", "Source"], rows: read.settings.lines.flatMap((s) => { const l = read.lines.find((x) => x.id === s.id); return [
        ...(s.wind ? [[s.id, "Wind", ft(s.wind.ft), factorsText(l?.windFactors ?? [], units), ft(l?.windFt ?? null), print(s.wind.source)]] : []),
        ...(s.seismic ? [[s.id, "Seismic", ft(s.seismic.ft), factorsText(l?.seismicFactors ?? [], units), ft(l?.seismicFt ?? null), print(s.seismic.source)]] : []),
      ]; }) },
      { title: "Braced wall panels", headers: ["Line", "Wall", "Method", "Length", "Counts for", "Note"], rows: read.lines.flatMap((l) => l.panels.map((p) => [l.id, p.wallId, print(BRACING_METHODS[p.method]), lengthText(p.lengthMm, units), p.counted ? lengthText(p.creditMm, units) : "not counted", print(p.why ?? "-")])).slice(0, 120) },
      { title: "Findings", headers: ["Severity", "Finding"], rows: read.findings.length ? read.findings.slice(0, 40).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "worst", label: "Greatest length needed / provided (prescriptive bracing, not a designed lateral system)" },
  };
}
export const WALL_BRACING_SHEET: CalcSheetTemplateRow = { id: WALL_BRACING_SHEET_ID, label: "Wall bracing: braced wall lines, panels and lengths (IRC R602.10)", discipline: "structure", subjectKinds: ["component"], build: (model, request) => wallBracingSheetSpec(model, request) };
export const WALL_BRACING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: WALL_BRACING_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isWallBracing(el)) return false;
    for (const dep of wallBracingOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  couldRead: (elements, id, candidate) => isWallBracing(elements[id]) && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : candidate.kind === "wall" || candidate.kind === "opening"),
};
