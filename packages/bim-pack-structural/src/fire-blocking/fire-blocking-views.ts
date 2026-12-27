// SPDX-License-Identifier: Apache-2.0
import { isCodeRecordOf } from "../code-record";
import { areaText, elementsOfKind, unitSystemOf, lengthText, quantityText, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print, stockThickness } from "../calc-words";
import { DRAFTSTOP_FT2, fireBlockCuts, fireBlockingOf, type FireBlock } from "./fire-blocking-from-model";
import { FIRE_BLOCKING_CLASS, FIRE_BLOCKS_DRAWN_KEY, FIREBLOCK_MATERIALS, isFireBlocking, readDrawnBlocks } from "./fire-blocking-settings";

/**
 * What fire blocking draws and prints. Once the blocks are saved, the parts
 * are the blocks and the set draws nothing. In plan each block is its outline
 * with a diagonal, on its floor's own level.
 */
const box = (b: FireBlock): number[] => {
  const [p, q, r] = b.outline as [Vec2, Vec2, Vec2];
  return [(p.x + r.x) / 2, (p.y + r.y) / 2, b.z0, (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI, b.lengthMm, Math.hypot(r.x - q.x, r.y - q.y), b.z1 - b.z0].map((v) => Math.round(v * 10) / 10);
};
export const FIRE_BLOCKING_BODY: ClassSolidsRow = {
  classId: FIRE_BLOCKING_CLASS, label: "Fire blocking",
  solids(el, ctx) {
    const drawn = readDrawnBlocks(el);
    const read = drawn ? null : fireBlockingOf(ctx.elements, el);
    return (drawn ?? (read && !read.saved ? read.blocks.map(box) : [])).map(([x = 0, y = 0, z = 0, deg = 0, l = 0, w = 0, h = 0]): ClassSolidPart => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const at = (u: number, v: number): Vec2 => ({ x: x + u * c - v * s, y: y + u * s + v * c });
      return { shape: { form: "prism", category: "structure", role: "architecture", outline: [at(-l / 2, -w / 2), at(l / 2, -w / 2), at(l / 2, w / 2), at(-l / 2, w / 2)], z0: z, z1: z + h } };
    });
  },
};
/** A block at a floor's ceiling level hangs this far, at most, under that floor's level. */
const FRAMING_MM = 900;
export const FIRE_BLOCKING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: FIRE_BLOCKING_CLASS, label: "Fire blocking",
  planGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : fireBlockingOf(ctx.elements, el);
    if (!read || read.saved) return [];
    const here = ctx.elements[ctx.levelId];
    const base = here?.kind === "level" ? here.elevationMm : 0;
    const next = elementsOfKind(ctx.elements, "level").flatMap((l) => (l.kind === "level" && l.elevationMm > base + 1 ? [l.elevationMm] : [])).sort((a, b) => a - b)[0] ?? Infinity;
    const out: PlanGraphic[] = [];
    const drawn = new Set<string>();
    for (const b of read.blocks) {
      if (b.z0 < base - FRAMING_MM || b.z0 >= next - FRAMING_MM) continue;
      // The floor-level block stands over the ceiling-level one: one mark for both.
      const k = b.outline.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join();
      if (drawn.has(k)) continue;
      drawn.add(k);
      const [p, , r] = b.outline as [Vec2, Vec2, Vec2];
      out.push({ form: "polyline", points: b.outline, closed: true, pen: "thin" }, { form: "polyline", points: [p, r], closed: false, pen: "thin" });
    }
    // A draftstop hangs under its floor, drawn on that floor's own plan.
    for (const d of read.draftstops) if (d.top >= base - FRAMING_MM && d.top < next - FRAMING_MM) out.push({ form: "line", a: d.a, b: d.b, pen: "wide", dash: "8 3 2 3" }, { form: "text", at: { x: (d.a.x + d.b.x) / 2, y: (d.a.y + d.b.y) / 2 }, text: "DRAFTSTOP", heightMm: 2, rotationDeg: 0, anchor: "middle" });
    return out;
  },
};
/** A guest gets the blocks' boxes: no code record, decision or source. */
export const FIRE_BLOCKING_PLAY_VALUES: PlayValuesRow = {
  id: "structural.fire_blocking", keys: [],
  forClass: {
    classId: FIRE_BLOCKING_CLASS, keys: [FIRE_BLOCKS_DRAWN_KEY],
    read(el, elements): Record<string, string> {
      const read = fireBlockingOf(elements, el);
      return read && !read.saved && read.blocks.length ? { [FIRE_BLOCKS_DRAWN_KEY]: JSON.stringify(read.blocks.map(box)) } : {};
    },
  },
};

export const FIRE_BLOCKING_SHEET_ID = "struct.fire_blocking_schedule";
export function fireBlockingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const read = el && isFireBlocking(el) ? fireBlockingOf(model.elements, el) : null;
  if (!el || !read) return { refused: "Pick a fire blocking set for this block." };
  const units = unitSystemOf(model);
  const scope = read.settings.scope;
  const open = read.places.filter((p) => p.status === "input").length;
  return {
    template: FIRE_BLOCKING_SHEET_ID, title: `Fire blocking ${el.id}: ${!read.record.ok ? "NOT WORKED OUT" : open || !read.complete ? `${open} PLACES TO DECIDE` : "every place found is met, blocked or noted"}`,
    inputs: [{ key: "blocks", label: "Fire blocks", unit: "1", bind: { from: "typed", value: read.blocks.length }, basis: "one per open stud space" }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "IRC 2021 R302.11, R302.11.1, R302.12", note: `Fireblocking locations 1, 2, 3 and 6, its materials, and draftstopping over ${areaText(DRAFTSTOP_FT2 * 304.8 ** 2, units)}. Item 4 (openings around services) is the model check struct.fire_blocking_services; item 5 (chimneys, R1003.19) is not covered.` },
      { section: "Not a rating", note: "Fireblocking slows fire in concealed spaces. It is not a tested fire-resistance rating or a listed penetration firestop, and none is stated here." },
    ],
    sections: [
      { title: "Basis (stated)", headers: ["Item", "Value", "Source"], rows: [
        ["Code of Record", print(read.record.ok ? `IRC ${read.record.record.edition}` : "NOT CONFIRMED"), print(read.record.ok ? read.record.record.source : read.record.reason)],
        ["Building", scope ? scope.dwelling.kind.replace(/_/g, " ") : "NOT STATED", print(scope?.dwelling.source ?? "-")],
        ["Material", print(scope ? FIREBLOCK_MATERIALS[scope.material.kind] : "NOT STATED"), print(scope?.material.source ?? "-")],
        ["Local amendments", print(scope?.amendments?.text ?? "NOT STATED: model code only"), print(scope?.amendments?.source ?? "-")],
        ["Structural blocking in the floors", `${read.structuralBlocking} pieces`, "not counted as fire blocking"],
      ] },
      { title: "Places", headers: ["Place", "Section", "Status", "Spaces"], rows: read.places.slice(0, 60).map((p) => [print(p.text), p.section, p.status === "input" ? "TO DECIDE" : p.status, p.spaces ? String(p.spaces) : "-"]) },
      { title: "Fire block cut list", headers: ["Size", "Length", "Count"], rows: read.blocks.length ? fireBlockCuts(read.blocks).map((r) => [r.size, lengthText(r.lengthMm, units), String(r.count)]) : [["-", read.materialFaceMm2 ? `${quantityText(units, "area", read.materialFaceMm2 / 1e6)} of material` : "none", "-"]] },
      ...(read.draftstops.length ? [{ title: `Draftstops (${stockThickness(25.4 / 2, units)} gypsum board, ${stockThickness(25.4 * 3 / 8, units)} wood structural panel or another R302.12.1 material, fastened to the framing)`, headers: ["Draftstop", "Floor framing", "Length", "Height"], rows: read.draftstops.map((d, i) => [`D${i + 1}`, print(d.place.split("/")[0] ?? ""), lengthText(d.lengthMm, units), lengthText(d.top - d.under, units)]) }] : []),
      { title: "Findings", headers: ["Severity", "Finding"], rows: read.findings.length ? read.findings.slice(0, 40).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "blocks", label: "Fire blocks (locations and quantities, not a fire-resistance rating)" },
  };
}
export const FIRE_BLOCKING_SHEET: CalcSheetTemplateRow = { id: FIRE_BLOCKING_SHEET_ID, label: "Fire blocking: places, blocks and what is left to decide", discipline: "structure", subjectKinds: ["component"], build: (model, request) => fireBlockingSheetSpec(model, request) };
export const FIRE_BLOCKING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: FIRE_BLOCKING_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isFireBlocking(el)) return false;
    out.add(el.id);
    for (const dep of fireBlockingOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  couldRead: (elements, id, candidate) => isFireBlocking(elements[id]) && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : ["wall", "ceiling", "architecture.stair", "component", "opening"].includes(candidate.kind)),
};
