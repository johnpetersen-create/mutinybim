// SPDX-License-Identifier: Apache-2.0
import { isCodeRecordOf } from "../code-record";
import { areaText, elementsOfKind, unitSystemOf, fineLengthText, type BimElement, type UnitSystem, lengthText, quantityText, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print, stockThickness } from "../calc-words";
import { areaBoth, DRAFTSTOP_FT2, fireBlockCuts, fireBlockingOf, type FireBlock } from "./fire-blocking-from-model";
import { gapText } from "./enclosure";
import { assemblyName, assemblyStale, type ListedAssembly } from "./listed-assemblies";
import { boardText } from "./under-stair";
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
/** The levels whose plans show any of it: the walls', and each a stated space stands on or passes through. */
function levelsShown(elements: Readonly<Record<string, BimElement>>, el: BimElement): string[] {
  const read = fireBlockingOf(elements, el);
  if (!read) return [];
  const at = [...read.walls.map((w) => w.z), ...read.outlines.map((o) => o.z), ...read.underStairs.map((u) => u.z), ...(read.saved ? [] : read.blocks.map((b) => b.z0 + FRAMING_MM))];
  const levels = elementsOfKind(elements, "level").flatMap((l) => (l.kind === "level" ? [l] : [])).sort((a, b) => a.elevationMm - b.elevationMm);
  return levels.filter((l, i) => at.some((z) => z >= l.elevationMm - 1 && z < (levels[i + 1]?.elevationMm ?? Infinity) - 1)).map((l) => l.id);
}
/** A block at a floor's ceiling level hangs this far, at most, under that floor's level. */
const FRAMING_MM = 900;
export const FIRE_BLOCKING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: FIRE_BLOCKING_CLASS, label: "Fire blocking",
  onLevels: (el, elements) => levelsShown(elements, el),
  planGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : fireBlockingOf(ctx.elements, el);
    if (!read) return [];
    const here = ctx.elements[ctx.levelId];
    const base = here?.kind === "level" ? here.elevationMm : 0;
    const next = elementsOfKind(ctx.elements, "level").flatMap((l) => (l.kind === "level" && l.elevationMm > base + 1 ? [l.elevationMm] : [])).sort((a, b) => a - b)[0] ?? Infinity;
    const out: PlanGraphic[] = [];
    const drawn = new Set<string>();
    // Saved, the blocks are parts that draw themselves; the spaces are still the set's.
    for (const b of read.saved ? [] : read.blocks) {
      if (b.z0 < base - FRAMING_MM || b.z0 >= next - FRAMING_MM) continue;
      // The floor-level block stands over the ceiling-level one: one mark for both.
      const k = b.outline.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join();
      if (drawn.has(k)) continue;
      drawn.add(k);
      const [p, , r] = b.outline as [Vec2, Vec2, Vec2];
      out.push({ form: "polyline", points: b.outline, closed: true, pen: "thin" }, { form: "polyline", points: [p, r], closed: false, pen: "thin" });
    }
    // A draftstop hangs under its floor, drawn on that floor's own plan.
    for (const d of read.draftstops) if (d.top >= base - FRAMING_MM && d.top < next - FRAMING_MM) out.push({ form: "line", a: d.a, b: d.b, pen: "wide", dash: "center" }, { form: "text", at: { x: (d.a.x + d.b.x) / 2, y: (d.a.y + d.b.y) / 2 }, text: "DRAFTSTOP", heightMm: 2, rotationDeg: 0, anchor: "middle" });
    // A stated space on its own level's plan, and on each floor's it passes through.
    for (const s of read.outlines) if (Math.abs(s.z - base) < 1) {
      const n = s.outline.length || 1;
      out.push({ form: "polyline", points: s.outline, closed: true, pen: "medium", ...(s.word === "CHIMNEY" ? {} : { dash: "dashed" }) }, { form: "text", at: { x: s.outline.reduce((t, p) => t + p.x, 0) / n, y: s.outline.reduce((t, p) => t + p.y, 0) / n }, text: s.word, heightMm: 2, rotationDeg: 0, anchor: "middle" });
    }
    // The space under a stair: its outline, and a heavy line on the face of each wall that is lined (R302.7).
    for (const u of read.underStairs) if (Math.abs(u.z - base) < 1 && u.applies) {
      const open = u.covers.some((c) => c.problem !== null);
      const all = u.footprints.flat();
      const n = all.length || 1;
      for (const points of u.footprints) out.push({ form: "polyline", points, closed: true, pen: "thin", dash: "dashed" });
      for (const f of u.faces) out.push({ form: "line", a: f.a, b: f.b, pen: "wide", ...(open ? { dash: "hidden" } : {}) });
      // Where nothing closes the space in, named as the sheet names it.
      const OUT = { north: [0, 130], south: [0, -190], east: [330, -30], west: [-330, -30] } as const;
      for (const [i, g] of u.regions.flatMap((r) => r.gaps).entries()) out.push({ form: "line", a: g.a, b: g.b, pen: "medium", dash: "dotted" }, { form: "text", at: { x: (g.a.x + g.b.x) / 2 + OUT[g.side][0], y: (g.a.y + g.b.y) / 2 + OUT[g.side][1] }, text: `GAP ${i + 1}`, heightMm: 1.6, rotationDeg: 0, anchor: "middle" });
      // In short lines, clear of the stair's centerline and its arrow.
      const mid = { x: all.reduce((t, p) => t + p.x, 0) / n, y: all.reduce((t, p) => t + p.y, 0) / n };
      for (const [text, up] of [["UNDER STAIR (R302.7)", 190], [open ? "LINING TO DECIDE" : `${boardText(u.requiredIn, ctx.unitSystem ?? "imperial").toUpperCase()} INSIDE`, -190]] as const) out.push({ form: "text", at: { x: mid.x, y: mid.y + up }, text, heightMm: 1.6, rotationDeg: 0, anchor: "middle" });
    }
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

/** What a listing allows, in its own limits: whatever it doesn't state is said, not filled in. */
function permitsText({ permits: p, kind }: ListedAssembly, units: UnitSystem): string {
  const len = (v: number) => fineLengthText(v * 25.4, units);
  const said = (what: string, v: string | undefined) => `${what} ${v ?? "NOT STATED"}`;
  return [
    p.host.replace(/_/g, " "), said("in", p.constructions?.join(" or ")), ...(p.hostThicknessMinIn === undefined ? [] : [`${len(p.hostThicknessMinIn)} thick or more`]),
    ...(kind === "shaft" ? [] : [
      said("round", p.penetrant ? `${p.penetrant.what} to ${len(p.penetrant.maxIn)}` : undefined), said("of", p.penetrant?.materials?.join(" or ")), said("gap", p.annularIn ? `${len(p.annularIn.min)} to ${len(p.annularIn.max)}` : undefined),
      said("insulation", p.insulationIn ? `${len(p.insulationIn.min)} to ${len(p.insulationIn.max)}` : undefined), said("sleeve", p.sleeve?.replace(/_/g, " ")),
    ]),
  ].join(", ");
}

export const FIRE_BLOCKING_SHEET_ID = "struct.fire_blocking_schedule";
export function fireBlockingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const read = el && isFireBlocking(el) ? fireBlockingOf(model.elements, el) : null;
  if (!el || !read) return { refused: "Pick a fire blocking set for this block." };
  const units = unitSystemOf(model);
  const area = (mm2: number) => (units === "metric" ? `${(mm2 / 1e6).toFixed(2)} m²` : areaBoth(mm2));
  const scope = read.settings.scope;
  const open = read.places.filter((p) => p.status === "input").length;
  return {
    template: FIRE_BLOCKING_SHEET_ID, title: `Fire blocking ${el.id}: ${!read.record.ok ? "NOT WORKED OUT" : open || !read.complete ? `${open} PLACES TO DECIDE` : "every place found is met, blocked or noted"}`,
    inputs: [{ key: "blocks", label: "Fire blocks", unit: "1", bind: { from: "typed", value: read.blocks.length }, basis: "one per open stud or stringer space" }], lookups: [], steps: [], checks: [],
    citations: [
      { section: "IRC 2021 R302.11, R302.11.1, R302.12", note: `Fireblocking locations 1, 2, 3, 5 and 6, its materials, and draftstopping over ${areaText(DRAFTSTOP_FT2 * 304.8 ** 2, units)}. Item 4 (openings around services) is the model check struct.fire_blocking_services.` },
      ...(read.underStairs.length ? [{ section: "IRC 2021 R302.7", note: "An enclosed space under a stair with a door or access panel into it: its walls, the stair's underside and any soffits are lined on the enclosed side. Fireblocking between the stringers (R302.11 item 3) is a separate rule and does not stand in for it. It asks nothing of the door, the fasteners or the joints; R702.3.5 has the rule for fastening gypsum board, and what is stated is compared only with the specification stated." }] : []),
      { section: "IRC 2021 R1003.18, R1003.19, R1005.1", note: "A chimney's clearance to the listed framing, and noncombustible fireblocking round it. A factory-built chimney goes by its listing, as stated. Soffits, stringers, linings, chimneys and chases are stated by the engineer, not modeled." },
      { section: "Not a rating", note: "Fireblocking slows fire in concealed spaces. It is not a tested fire-resistance rating or a listed penetration firestop, and none is worked out here. A listed assembly below is what someone supplied." },
    ],
    sections: [
      { title: "Basis (stated)", headers: ["Item", "Value", "Source"], rows: [
        ["Code of Record", print(read.record.ok ? `IRC ${read.record.record.edition}` : "NOT CONFIRMED"), print(read.record.ok ? read.record.record.source : read.record.reason)],
        ["Building", scope ? scope.dwelling.kind.replace(/_/g, " ") : "NOT STATED", print(scope?.dwelling.source ?? "-")],
        ["Material", print(scope ? FIREBLOCK_MATERIALS[scope.material.kind] : "NOT STATED"), print(scope?.material.source ?? "-")],
        ["Local amendments", print(scope?.amendments?.text ?? "NOT STATED: model code only"), print(scope?.amendments?.source ?? "-")],
        ["Structural blocking in the floors", `${read.structuralBlocking} pieces`, "not counted as fire blocking"],
      ] },
      { title: "Places", headers: ["Place", "Section", "Closed by", "Status", "Spaces"], rows: read.places.slice(0, 60).map((p) => [print(p.text), p.section, p.closure === "rated" ? "rated assembly" : p.closure === "lining" ? "gypsum board" : p.closure, p.status === "input" ? "TO DECIDE" : p.status, p.spaces ? String(p.spaces) : "-"]) },
      { title: "Fire block cut list", headers: ["Size", "Length", "Count"], rows: read.blocks.length ? fireBlockCuts(read.blocks).map((r) => [r.size, lengthText(r.lengthMm, units), String(r.count)]) : [["-", read.materialFaceMm2 ? `${quantityText(units, "area", read.materialFaceMm2 / 1e6)} of material` : "none", "-"]] },
      ...(read.underStairs.some((u) => u.applies) ? [{ title: "Lining under stairs, on the enclosed side (IRC R302.7; not fireblocking, not a rating)", headers: ["Surface", "Where", "Area", "Covered by", "Put up"], rows: read.underStairs.filter((u) => u.applies).flatMap((u) => u.covers.map((c) => [
        print(`${u.stair}: ${c.surface}`), c.surface === "walls" ? print(u.faces.map((f) => `${f.wall}, ${f.faces} face`).join("; ") || "none in the model") : c.surface === "underside" ? "stringers and landing" : "as built", c.areaMm2 === null ? "NOT MEASURED" : area(c.areaMm2), c.by ? print(c.by) : `TO DECIDE: ${print(c.problem ?? "")}`, print(c.attachment),
      ])) }] : []),
      ...(read.underStairs.some((u) => u.regions.length) ? [{ title: "What closes the space under stairs in (read from the walls; 1/2 in tolerance, this check's own)", headers: ["Stair, and what closes it in", "Gaps", "Doors into it"], rows: read.underStairs.filter((u) => u.regions.length).map((u) => {
        const gaps = u.regions.flatMap((r) => r.gaps);
        return [print(`${u.stair}: ${[...new Set(u.regions.flatMap((r) => r.walls))].join(", ") || "no wall"}`), gaps.length ? print(gaps.map((g, i) => `GAP ${i + 1}: ${gapText(g, area, (mm) => lengthText(mm, units))}`).join("; ")) : "none", print(u.doors.map((d) => `${d.id}, ${area(d.areaMm2)}`).join("; ") || "none")];
      }) }] : []),
      ...(read.settings.assemblies.length ? [{ title: "Listed assemblies supplied (hours are the listing's, as stated)", headers: ["For", "Assembly", "Permits", "Limits", "Compared by", "Current"], rows: read.settings.assemblies.map((a) => [
        print(a.covers.join(", ")), print(assemblyName(a)), print(permitsText(a, units)), print(a.limits), a.matched ? print(`${a.matched.text} ${a.matched.on ? ` on ${a.matched.on}` : ""} (${a.matched.source})`) : "NOT COMPARED", print(assemblyStale(a, scope?.asOf).join("; ") || (a.expires ? `to ${a.expires}` : "no last day stated")),
      ]) }] : []),
      ...(read.chimneyRings.length ? [{ title: "Noncombustible fireblocking round chimneys (never lumber)", headers: ["Place", "Material", "Area"], rows: read.chimneyRings.map((r) => [print(r.place), print(r.material), r.areaMm2 ? area(r.areaMm2) : "NO OPENING FRAMED"]) }] : []),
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
  couldRead: (elements, id, candidate) => isFireBlocking(elements[id]) && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : ["wall", "ceiling", "architecture.stair", "architecture.roof", "slab", "level", "component", "opening"].includes(candidate.kind)),
};
