// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, levelOf, lengthText, querySurfaceProfile, unitSystemOf, type BimElement, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic, type SectionGraphic, type SectionGraphicsContext, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { footingPlanOutline, footingTopMm } from "../bodies";
import { printableCalcText as print } from "../calc-words";
import { footingDepthAt } from "./concrete-under";
import type { DepthCheck } from "./embedment";
import { FOUNDATION_DEPTH_NOT_CHECKED, foundationDepthOf, type FootingSlope, type FoundationDepthRead } from "./foundation-depth-from-model";
import { FOUNDATION_BOLTS_DRAWN_KEY, FOUNDATION_DEPTH_CLASS, isFoundationDepth, readDrawnBolts } from "./foundation-depth-settings";
import type { AnchorItem } from "./sill-anchor";

const ring = (c: Vec2, r: number): Vec2[] => Array.from({ length: 8 }, (_, i) => ({ x: c.x + r * Math.cos(((i + 0.5) * Math.PI) / 4), y: c.y + r * Math.sin(((i + 0.5) * Math.PI) / 4) }));

type DrawnBolt = readonly [x: number, y: number, z0: number, z1: number, radius: number];
/** From their embedment to an inch over the plate. */
const boltsOf = (read: FoundationDepthRead): DrawnBolt[] => {
  const c = read.criteria;
  const r = (n: number) => Math.round(n * 100) / 100;
  const sill = c ? read.bolts.map((b): DrawnBolt => [r(b.at.x), r(b.at.y), r(b.plateBottomMm - c.embedIn * 25.4), r(b.plateTopMm + 25.4), r((c.diameterIn * 25.4) / 2)]) : [];
  // A hold-down's anchor, where one is stated, to 4 in over the concrete.
  return [...sill, ...read.holdDowns.flatMap((h): DrawnBolt[] => {
    const a = read.settings?.holdDowns?.find((x) => x.id === h.id)?.anchor;
    return a && h.at && h.plateBottomMm !== null ? [[r(h.at.x), r(h.at.y), r(h.plateBottomMm - a.embedIn * 25.4), r(h.plateBottomMm + 101.6), r((a.diameterIn * 25.4) / 2)]] : [];
  })];
};
/** The sill bolts and hold-down anchors. The footings and walls draw themselves. */
export const FOUNDATION_DEPTH_BODY: ClassSolidsRow = {
  classId: FOUNDATION_DEPTH_CLASS, label: "Foundation depth review",
  solids(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const drawn = readDrawnBolts(el);
    const read = drawn ? null : foundationDepthOf(ctx.elements, el);
    const floor = ctx.floorMm - (levelOf(ctx.elements, el)?.elevationMm ?? 0);
    return (drawn ?? (read ? boltsOf(read) : [])).map(([x, y, z0, z1, radius]): ClassSolidPart => ({ shape: { form: "prism", category: "structure", role: "architecture", outline: ring({ x, y }, radius), z0: floor + z0, z1: floor + z1 } }));
  },
};
/** A guest gets where the bolts stand: no depth, frost figure, jurisdiction, report or source. */
export const FOUNDATION_DEPTH_PLAY_VALUES: PlayValuesRow = {
  id: "structural.foundation_depth", keys: [],
  forClass: {
    classId: FOUNDATION_DEPTH_CLASS, keys: [FOUNDATION_BOLTS_DRAWN_KEY],
    read(el, elements): Record<string, string> {
      // The walls, framing and records it reads can be added later, so it is read again after any edit. Listing the keys
      // asks for that. `elementKeys` may not: it answers from an index another record's reading has built.
      const read = Object.keys(elements).length ? foundationDepthOf(elements, el) : null;
      const at = read ? boltsOf(read) : [];
      return at.length ? { [FOUNDATION_BOLTS_DRAWN_KEY]: JSON.stringify(at) } : {};
    },
  },
};
const diamond = (c: Vec2, r: number, turnDeg: number): Vec2[] => [0, 90, 180, 270].map((a) => ({ x: c.x + r * Math.cos(((a + turnDeg) * Math.PI) / 180), y: c.y + r * Math.sin(((a + turnDeg) * Math.PI) / 180) }));
const COVER_TEXT = 1.8;
/** Where a line through a footing's outline goes in and out, as distances along it. */
function crossings(outline: readonly Vec2[], start: Vec2, axis: Vec2): readonly (readonly [number, number])[] {
  const along = (p: Vec2) => (p.x - start.x) * axis.x + (p.y - start.y) * axis.y, off = (p: Vec2) => (p.y - start.y) * axis.x - (p.x - start.x) * axis.y;
  const cuts = outline.flatMap((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a, [x, y] = [off(a), off(b)];
    return x > 0 === y > 0 ? [] : [along(a) + ((along(b) - along(a)) * x) / (x - y)];
  }).sort((x, y) => x - y);
  return cuts.flatMap((u, i) => { const to = cuts[i + 1]; return i % 2 === 0 && to !== undefined ? [[u, to] as const] : []; });
}
/**
 * In a section, over the footings it cuts: the ground surfaces the review
 * reads, and the depth of each footing's bottom below the lower ground at that
 * face. It is the depth at the cut, so it is marked LEAST only where the
 * footing's own least depth is within a foot of it. A stated elevation draws
 * as a dashed line.
 */
function groundInSection(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const read = ctx.detail === "coarse" || readDrawnBolts(el) ? null : foundationDepthOf(ctx.elements, el), s = read?.settings;
  if (!read || !s) return null;
  const lift = ctx.floorMm - (levelOf(ctx.elements, el)?.elevationMm ?? 0), units = ctx.unitSystem ?? "imperial";
  const point = (u: number): Vec2 => ({ x: ctx.cutStart.x + ctx.axis.x * u, y: ctx.cutStart.y + ctx.axis.y * u });
  const out: SectionGraphic[] = [], drawn = new Map<string, [number, number]>();
  const add = (graphic: PlanGraphic) => { out.push({ graphic, depthMm: 0 }); };
  const spans = read.footings.flatMap((f) => {
    const footing = ctx.elements[f.id], outline = footing ? footingPlanOutline(footing) : null, top = footing ? footingTopMm(ctx.elements, footing) : null;
    return footing && outline && top !== null ? crossings(outline, ctx.cutStart, ctx.axis).map((span) => ({ f, footing, top, span, grade: s.footings.find((x) => x.id === f.id)?.grade ?? s.grade })) : [];
  });
  if (!spans.length) return null;
  const from = Math.min(...spans.map((x) => x.span[0])) - 3000, to = Math.max(...spans.map((x) => x.span[1])) + 3000;
  const profile = (id: string) => {
    const surface = ctx.elements[id];
    return surface ? (querySurfaceProfile(ctx.elements, point(from), point(to), { elementId: surface.id }) ?? []).filter((p) => !p.conflicting).map((p) => ({ u0: from + p.fromMm, u1: from + p.toMm, z0: p.fromElevationMm, z1: p.toElevationMm })) : [];
  };
  const heightAt = (grade: NonNullable<(typeof spans)[number]["grade"]>, u: number): number | null => {
    if ("elevationIn" in grade) return grade.elevationIn * 25.4;
    const zs = grade.surfaces.map((id) => { const p = profile(id).find((q) => u >= q.u0 - 0.5 && u <= q.u1 + 0.5); return p ? p.z0 + (p.u1 > p.u0 ? ((p.z1 - p.z0) * (u - p.u0)) / (p.u1 - p.u0) : 0) : null; });
    return zs.some((z) => z === null) ? null : Math.min(...zs.filter((z): z is number => z !== null));
  };
  for (const x of spans) {
    if (!x.grade) continue;
    for (const key of "surfaces" in x.grade ? x.grade.surfaces : [`=${x.grade.elevationIn}`]) {
      const had = drawn.get(key);
      drawn.set(key, [Math.min(had?.[0] ?? Infinity, x.span[0] - 3000), Math.max(had?.[1] ?? -Infinity, x.span[1] + 3000)]);
    }
  }
  for (const [key, [a, b]] of drawn) {
    if (key.startsWith("=")) { const z = Number(key.slice(1)) * 25.4 + lift; add({ form: "line", a: { x: a, y: z }, b: { x: b, y: z }, pen: "medium", dash: "dashed" }); continue; }
    for (const p of profile(key)) {
      const [u0, u1] = [Math.max(a, p.u0), Math.min(b, p.u1)], z = (u: number) => p.z0 + (p.u1 > p.u0 ? ((p.z1 - p.z0) * (u - p.u0)) / (p.u1 - p.u0) : 0) + lift;
      if (u1 > u0) add({ form: "line", a: { x: u0, y: z(u0) }, b: { x: u1, y: z(u1) }, pen: "medium" });
    }
  }
  for (const { f, footing, top, span, grade } of spans) {
    if (!grade || f.coverMm === null || f.place === "interior") continue;
    const faces = [{ u: span[0], out: -1 }, { u: span[1], out: 1 }].flatMap((e) => {
      const z = heightAt(grade, e.u), bottom = top - (footingDepthAt(ctx.elements, footing, point(e.u - e.out)) ?? 0);
      return z === null ? [] : [{ ...e, z, bottom, cover: z - bottom }];
    });
    const least = faces.reduce<(typeof faces)[number] | null>((m, e) => (!m || e.cover < m.cover ? e : m), null);
    if (!least) continue;
    const u = least.u + least.out * 150, tick = 40, here = point(least.u), governs = f.at !== null && Math.hypot(f.at.x - here.x, f.at.y - here.y) < 305;
    add({ form: "line", a: { x: u, y: least.bottom + lift }, b: { x: u, y: least.z + lift }, pen: "thin" });
    for (const z of [least.bottom, least.z]) add({ form: "line", a: { x: u - tick, y: z + lift - tick }, b: { x: u + tick, y: z + lift + tick }, pen: "medium" });
    add({ form: "line", a: { x: least.u, y: least.bottom + lift }, b: { x: u + least.out * 60, y: least.bottom + lift }, pen: "thin" });
    add({ form: "text", at: { x: u + least.out * 60, y: (least.bottom + least.z) / 2 + lift }, text: `${lengthText(least.cover, units)}${governs ? " LEAST" : ""}`, heightMm: COVER_TEXT, rotationDeg: 0, anchor: least.out > 0 ? "start" : "end" });
  }
  return out;
}
/** Each bolt as a cross in a circle, drawn a little over size so it reads on a foundation plan. A triangle marks where a footing's least depth is, a square a hold-down. A diamond round a bolt or a hold-down says its strength isn't shown: placed is not checked. */
export const FOUNDATION_DEPTH_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: FOUNDATION_DEPTH_CLASS, label: "Foundation depth review",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    // A guest's copy has the bolts and nothing else.
    const drawn = readDrawnBolts(el), read = drawn ? null : foundationDepthOf(ctx.elements, el);
    const bolts = drawn ? drawn.map(([x, y]) => ({ x, y })) : (read?.bolts ?? []).map((b) => b.at);
    return [
      ...bolts.flatMap((at): PlanGraphic[] => [
        { form: "polyline", points: ring(at, 38), closed: true, pen: "thin" },
        { form: "polyline", points: [{ x: at.x - 57, y: at.y }, { x: at.x + 57, y: at.y }], closed: false, pen: "thin" },
        { form: "polyline", points: [{ x: at.x, y: at.y - 57 }, { x: at.x, y: at.y + 57 }], closed: false, pen: "thin" },
      ]),
      ...(read?.holdDowns ?? []).flatMap((h): PlanGraphic[] => (h.at ? [{ form: "polyline", closed: true, pen: "medium", points: diamond(h.at, 76, 45) }] : [])),
      ...[...(read?.bolts ?? []).filter((b) => b.strength !== "met"), ...(read?.holdDowns ?? []).flatMap((h) => (h.at && h.status !== "met" ? [{ at: h.at }] : []))].map(({ at }): PlanGraphic => ({ form: "polyline", closed: true, pen: "medium", points: diamond(at, 120, 0) })),
      ...(read?.joints ?? []).map(({ at, wallId }): PlanGraphic => {
        const w = ctx.elements[wallId], l = w?.kind === "wall" ? Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) || 1 : 1;
        const n = w?.kind === "wall" ? { x: (-(w.end.y - w.start.y) / l) * 110, y: ((w.end.x - w.start.x) / l) * 110 } : { x: 110, y: 0 };
        return { form: "line", a: { x: at.x - n.x, y: at.y - n.y }, b: { x: at.x + n.x, y: at.y + n.y }, pen: "medium" };
      }),
      ...(read?.footings ?? []).flatMap((f): PlanGraphic[] => (f.at === null || f.place === "interior" ? [] : [{ form: "polyline", closed: true, pen: "medium", points: [{ x: f.at.x, y: f.at.y }, { x: f.at.x - 65, y: f.at.y + 115 }, { x: f.at.x + 65, y: f.at.y + 115 }] }])),
    ];
  },
  sectionGraphics: groundInSection,
};

export const FOUNDATION_DEPTH_SHEET_ID = "struct.foundation_depth_schedule";
const WORD: Record<DepthCheck["status"], string> = { met: "met", short: "SHORT", excepted: "excepted", not_applicable: "-", not_checked: "NOT CHECKED" };

const SLOPE_WORD: Record<FootingSlope["status"], string> = { met: "clear", short: "TOO NEAR", excepted: "accepted", not_applicable: "-", not_checked: "NOT CHECKED" };
/** The governing item of each check over all the bolts of a wall. */
function boltRows(read: FoundationDepthRead): readonly (readonly string[])[] {
  const worst = new Map<string, { readonly wall: string; readonly c: AnchorItem }>();
  const rank = (c: AnchorItem) => (c.status === "over" ? 1e6 : c.status === "not_checked" ? 1e3 : 0) + (c.ratio ?? 0);
  for (const b of read.bolts) for (const c of b.checks) { const key = `${b.wallId}|${c.key}`, had = worst.get(key); if (!had || rank(c) > rank(had.c)) worst.set(key, { wall: b.wallId, c }); }
  const size = (c: AnchorItem, v: number) => (c.unit === "lb" ? Math.round(v).toLocaleString("en-US") : v.toFixed(2));
  return [...worst.values()].map(({ wall, c }) => [print(wall), print(c.label), c.demand ? size(c, c.demand) : "-", c.capacity === null ? "-" : `${size(c, c.capacity)}${c.unit === "1" ? "" : ` ${c.unit}`}`, c.status === "met" ? (c.ratio === null ? "ok" : `${c.ratio.toFixed(2)} ok`) : c.status === "over" ? "OVER" : "NOT CHECKED", print(c.clause)]);
}

export function foundationDepthSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? foundationDepthOf(model.elements, el, units) : null;
  if (!el || !read) return { refused: "Pick a foundation depth review for this block." };
  const s = read.settings;
  const show = request.options?.["show"] ?? "all";
  if (show !== "all" && show !== "depths" && show !== "anchorage") return { refused: "options.show is \"depths\", \"anchorage\" or left out for the whole review." };
  const say = (mm: number) => lengthText(mm, units);
  const short = read.footings.some((f) => f.frost.status === "short" || f.minimum.status === "short"), near = read.footings.some((f) => f.slope.status === "short"), weak = read.bolts.some((b) => b.checks.some((c) => c.status === "over"));
  const cell = (c: DepthCheck) => (c.requiredMm === null || c.status === "excepted" ? WORD[c.status] : `${say(c.requiredMm)}, ${WORD[c.status]}`);
  const c = read.criteria;
  const hold = read.holdDowns.some((h) => h.status === "over"), low = read.drainage?.status === "short", foam = read.insulation?.status === "short", step = read.stepped.some((l) => l.status === "short");
  const placed = read.bolts.length > 0 && !s?.anchors?.design, unseen = read.footings.some((f) => f.slope.status === "not_checked");
  const verdict = short ? "A FOOTING IS TOO SHALLOW" : near ? "A FOOTING IS TOO NEAR A SLOPE" : low ? "THE FOUNDATION IS TOO LOW OVER ITS DRAIN" : foam ? "THE FROST INSULATION FALLS SHORT" : weak ? "A SILL BOLT DOES NOT PASS" : hold ? "A HOLD-DOWN DOES NOT PASS" : step ? "A STEPPED WALL LINE DOES NOT PASS"
    : placed ? "SILL BOLTS PLACED, STRENGTH NOT CHECKED" : !read.complete ? "not fully checked" : unseen ? "every listed depth met or excepted, slopes not all seen" : "every listed depth met or excepted";
  const RESULT = { met: "ok", over: "OVER", short: "SHORT", not_checked: "NOT CHECKED", not_applicable: "doesn't apply", excepted: "accepted" } as const;
  const lb = (v: number | null) => (v === null ? "-" : `${Math.round(v).toLocaleString("en-US")} lb`);
  const minimum = s?.minimum ? `${say(s.minimum.depthIn * 25.4)}: ${print(s.minimum.source)}` : read.code.ok ? `${say(304.8)}: IRC 2021 R403.1.4, exterior footings` : "NOT STATED";
  return {
    template: FOUNDATION_DEPTH_SHEET_ID,
    title: `Foundation depth: ${verdict}`,
    inputs: [{ key: "footings", label: "Footings reviewed", unit: "1", bind: { from: "typed", value: read.footings.length }, basis: "listed by the engineer" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Depth", note: "From the lowest ground right beside each footing, all round it, down to its bottom. Where a footing steps, the bottom at that place." },
      { section: "Code", note: read.code.ok ? `Code of Record: IRC ${read.code.record.edition}` : print(read.code.reason) },
      { section: "Not covered", note: FOUNDATION_DEPTH_NOT_CHECKED },
    ],
    sections: [
      ...(show === "anchorage" ? [] : [
        { title: "Site", headers: ["Item", "Stated"], rows: [
          ["Frost depth", s?.frost ? `${say(s.frost.depthIn * 25.4)}, ${s.frost.status === "confirmed" ? "confirmed" : "FOR INFORMATION ONLY"}: ${print(s.frost.source)}` : "NOT STATED"],
          ["Least depth", minimum], ["Jurisdiction", s?.jurisdiction ? print(s.jurisdiction) : "NOT STATED"], ["Geotechnical report", s?.geotechnical ? print(s.geotechnical) : "NOT STATED"],
          ["Ground", !s?.grade ? "stated by footing" : "surfaces" in s.grade ? `${s.grade.surfaces.length === 2 ? "the lower of two surfaces" : "one surface"}: ${print(s.grade.surfaces.join(", "))}` : `${say(s.grade.elevationIn * 25.4)}: ${print(s.grade.source)}`],
        ] },
        { title: "Footings", headers: ["Mark", "Where", "Bottom", "Lowest ground", "Depth", "Frost", "Least depth", "Slopes"], rows: read.footings.length ? read.footings.map((f) => [
          print(f.mark), f.place, say(f.bottomMm), f.lowestGradeMm === null ? "NOT KNOWN" : say(f.lowestGradeMm), f.coverMm === null ? "NOT KNOWN" : say(f.coverMm), cell(f.frost), cell(f.minimum), SLOPE_WORD[f.slope.status],
        ]) : [["-", "-", "-", "-", "-", "-", "-", "-"]] },
        ...(read.footings.some((f) => f.frost.status === "excepted") ? [{ title: "Exceptions to frost depth", headers: ["Mark", "Reason and source"], rows: read.footings.filter((f) => f.frost.status === "excepted").map((f) => [print(f.mark), print(f.frost.why)]) }] : []),
        ...(read.insulation ? [{ title: "Frost-protected shallow foundation (IRC R403.3)", headers: ["Item", "Result", "Reading"], rows: read.insulation.items.map((i) => [i.label, RESULT[i.status], print(i.why)]) }] : []),
        ...(read.drainage ? [{ title: `Foundation over the ${s?.drainage?.to.replace("_", " ") ?? "gutter"} (IRC R403.1.7.3)`, headers: ["Footing", "Top", "Asked for", "Result"], rows: read.drainage.rows.length ? read.drainage.rows.map((r) => [print(read.footings.find((f) => f.id === r.footingId)?.mark ?? r.footingId), r.topMm === null ? "NOT KNOWN" : say(r.topMm), say(r.neededMm), r.topMm === null ? "NOT CHECKED" : r.topMm >= r.neededMm - 0.5 ? "ok" : read.drainage?.status === "excepted" ? "accepted" : "LOW"]) : [["-", "-", "-", "NOT CHECKED"]] }] : []),
        ...(read.footings.some((f) => f.slope.worst || f.slope.status === "excepted") ? [{ title: "Slopes near a footing (IRC R403.1.7)", headers: ["Mark", "Reading"], rows: read.footings.filter((f) => f.slope.worst).map((f) => [print(f.mark), print(f.slope.why)]) }] : []),
      ]),
      ...(show === "depths" ? [] : [
        ...(s?.anchors ? [{ title: "Sill bolts", headers: ["Wall", "Plate", "Bolts", "Widest gap", "Note"], rows: read.plates.length ? read.plates.map((p) => [print(p.wallId), say(p.lengthMm), String(p.bolts), p.bolts > 1 ? say(p.widestGapMm) : "-", p.why ? print(p.why) : `${fineLengthText(s.anchors ? s.anchors.diameterIn * 25.4 : 0, units)} bolts, ${say(s.anchors ? s.anchors.embedIn * 25.4 : 0)} embedment${placed ? ". STRENGTH NOT CHECKED" : ""}`]) : [["-", "-", "-", "-", "NOT LAID OUT"]] }] : []),
        ...(c ? [{ title: "Bolt rule", headers: ["Item", "Value"], rows: [["Spacing, at most", say(c.spacingIn * 25.4)], ["End distance", `${fineLengthText(c.endMinIn * 25.4, units)} to ${fineLengthText(c.endMaxIn * 25.4, units)}`], ["Bolts in a plate, at least", String(c.perPiece)], ["Source", print(c.source)]] }] : []),
        ...(s?.anchors?.design ? [{ title: "Sill bolt strength, the governing bolt of each wall", headers: ["Wall", "Check", "Demand", "Strength", "Result", "Clause"], rows: boltRows(read).length ? boltRows(read) : [["-", "NOT CHECKED", "-", "-", "-", "-"]] }] : []),
        ...(read.holdDowns.length ? [{ title: "Hold-downs, from the wall to the footing", headers: ["Mark", "Link", "Name", "Load", "Strength", "Result", "Why"], rows: read.holdDowns.flatMap((h) => h.links.map((l) => [print(h.id), l.label, print(l.name), lb(l.demandLb), lb(l.capacityLb), `${l.ratio === null ? "" : `${l.ratio.toFixed(2)} `}${RESULT[l.status]}`, print(l.why)])) }] : []),
        ...(read.stepped.length ? [{ title: "Braced wall lines on a stepped foundation (IRC R602.11.2)", headers: ["Line", "Item", "Result", "Reading"], rows: read.stepped.flatMap((l) => (l.items.length ? l.items.map((i) => [print(l.line), i.label, RESULT[i.status], print(i.why)]) : [[print(l.line), "-", RESULT[l.status], print(l.why)]])) }] : []),
      ]),
      // What is open is said under either part.
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? read.findings.slice(0, 30).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "footings", label: "Footings reviewed (a schedule, not a finding of compliance)" },
  };
}
export const FOUNDATION_DEPTH_SHEET: CalcSheetTemplateRow = { id: FOUNDATION_DEPTH_SHEET_ID, label: "Foundation depth and sill bolts", discipline: "structure", subjectKinds: ["component"], build: (model, request) => foundationDepthSheet(model, request) };
export const FOUNDATION_DEPTH_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: FOUNDATION_DEPTH_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isFoundationDepth(el)) return false;
    for (const dep of foundationDepthOf(elements, el)?.dependsOn ?? []) { const other = elements[dep]; if (other) out.add(other.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isFoundationDepth(elements[id]) && ["wall", "opening", "component", "slab", "element_type", "determination", "level", "civil.grading_surface", "architecture.roof"].includes(candidate.kind),
};
