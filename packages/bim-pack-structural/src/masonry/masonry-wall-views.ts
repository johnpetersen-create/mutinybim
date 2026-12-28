// SPDX-License-Identifier: Apache-2.0
import { quantityText, lengthText, unitSystemOf, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { measure, metricText, printableCalcText as print, stockThickness } from "../calc-words";
import { MASONRY_NOT_CHECKED } from "./masonry-calcs";
import { masonrySectionBars } from "./masonry-section-bars";
import { masonrySolids, masonryWallOf } from "./masonry-wall-from-model";
import { isMasonryWall, MASONRY_GUEST_KEYS, MASONRY_WALL_CLASS, masonryGuestValues } from "./masonry-wall-settings";

/**
 * What a masonry wall draws and prints. In 3D every unit is its two shells and
 * its webs with real joints between, over the grout and bars, one body a
 * course. At coarse detail nothing: the wall's own outline stands for it.
 */
export const MASONRY_WALL_BODY: ClassSolidsRow = {
  classId: MASONRY_WALL_CLASS, label: "Masonry wall",
  solids(el, ctx) {
    const read = ctx.detail === "coarse" ? null : masonryWallOf(ctx.elements, el);
    if (!read) return [];
    const courses = new Map<number, { outline: ReturnType<typeof masonrySolids>[number]["outline"]; z0: number; z1: number; tilt1?: ReturnType<typeof masonrySolids>[number]["tilt1"] }[]>();
    for (const s of masonrySolids(read)) {
      // The veneer is bodies of its own.
      const k = Math.floor((s.z0 - read.baseMm) / 203.2 + 1e-6) + (s.part === "veneer" ? 1e4 : 0);
      const list = courses.get(k) ?? [];
      list.push({ outline: s.outline, z0: ctx.floorMm + s.z0, z1: ctx.floorMm + s.z1, ...(s.tilt1 ? { tilt1: s.tilt1 } : {}) });
      courses.set(k, list);
    }
    return [...courses.values()].map((blocks): ClassSolidPart => ({ shape: { form: "prisms", blocks, category: "structure", role: "architecture" } }));
  },
};

/** The course a plan cuts, about 4 ft up: its units, its grouted cells and its bars. */
export const MASONRY_WALL_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: MASONRY_WALL_CLASS, label: "Masonry wall",
  cutGraphics: (el, ctx) => masonrySectionBars(ctx, el),
  planGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : masonryWallOf(ctx.elements, el);
    if (!read?.units.length) return [];
    const lines = read.courseLinesIn;
    const cut = lines.findIndex((z) => z > 44);
    const course = cut < 0 ? read.courses : cut;
    const z = (((lines[course - 1] ?? 0) + (lines[course] ?? 0)) / 2) * 25.4;
    const out: PlanGraphic[] = [];
    const box = (b: { u0: number; u1: number; v0: number; v1: number }) => [read.toPlan(b.u0, b.v0), read.toPlan(b.u1, b.v0), read.toPlan(b.u1, b.v1), read.toPlan(b.u0, b.v1)];
    for (const u of read.units) if (u.course === course) out.push({ form: "polyline", points: box(u), closed: true, pen: "thin" });
    for (const g of read.grout) if (g.z0 < z && g.z1 > z) out.push({ form: "polyline", points: box(g), closed: true, pen: "thin" });
    for (const p of [...(read.veneer?.units ?? []), ...(read.veneer?.joints ?? [])]) if (p.z0 < z && p.z1 > z - 10) out.push({ form: "polyline", points: box(p), closed: true, pen: "thin" });
    for (const j of read.joints) out.push({ form: "polyline", points: box(j), closed: true, pen: "medium" });
    for (const b of read.bars) if (b.role !== "bond_beam" && b.role !== "corner_bar" && b.role !== "tie_bar" && b.role !== "lintel" && b.z0 < z && b.z1 > z) {
      out.push({ form: "polyline", points: box(b), closed: true, pen: "cut" });
    }
    return out;
  },
};

/** A guest gets what the masonry is laid from. No load, strength, source, maker or quantity allowance. */
export const MASONRY_WALL_PLAY_VALUES: PlayValuesRow = {
  id: "structural.masonry_wall", keys: [],
  forClass: { classId: MASONRY_WALL_CLASS, keys: MASONRY_GUEST_KEYS, read: masonryGuestValues },
};

export const MASONRY_SHEET_ID = "struct.masonry_wall_schedule";
/** A volume or a pressure, to a tenth. */
const tenth = (n: number) => n.toFixed(1);

export function masonryWallSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? masonryWallOf(model.elements, el, units) : null;
  if (!el || !read) return { refused: "Pick a masonry wall for this block." };
  const l = read.settings.layout;
  const d = read.settings.design;
  const q = read.quantities;
  const say = (mm: number) => lengthText(mm, units);
  // Preserve nominal US unit designations for ordering, but report measured
  // values and material quantities using the drawing's display profile.
  const metric = units === "metric";
  const thickness = (inch: number) => metric ? stockThickness(inch * 25.4, units) : `${Math.round(inch * 1000) / 1000} in`;
  const volume = (ft3: number) => metric ? quantityText(units, "volume", ft3, "ft3") : `${tenth(ft3)} cu ft`;
  const weight = (lb: number) => metric ? metricText(measure(lb, "lb")) : `${Math.round(lb).toLocaleString("en-US")} lb`;
  const stress = (psi: number) => metric ? metricText(measure(psi, "psi")) : `${psi} psi`;
  const state = !read.complete ? "INCOMPLETE" : read.engineering === "over" ? "A CHECK IS NOT MET" : read.engineering === "complete" ? "every listed check met" : "not fully checked";
  const accepted = read.choice === "current" ? (read.unresolved.length ? `ACCEPTED WITH ${read.unresolved.length} OPEN: ${read.despite ?? "no reason given"}` : "accepted for these loads") : read.choice === "stale" ? "ACCEPTED FOR OTHER LOADS OR GEOMETRY" : "not accepted";
  const bars = (b: { size: number; count: number }) => `${b.count}-No. ${b.size}`;
  const movement = read.joints.filter((j) => j.kind === "movement");
  const waste = l?.wastePct;
  /** Courses under a height, a joint over its bed line or on it. */
  const nth = (mm: number) => read.courseLinesIn.filter((z) => z > 0 && z < mm / 25.4 + 0.05).length;
  const groupRows = (detailing: boolean) => read.design.flatMap((r) => (r.result?.checks ?? []).filter((c) => (c.group === "detailing") === detailing).map((c) => [print(r.target), print(c.label), c.clause.replace(/^TMS 402-\d\d /, ""), c.ratio === null || !Number.isFinite(c.ratio) ? "-" : c.ratio.toFixed(2), c.status === "ok" ? "OK" : c.status === "over" ? "NOT MET" : "NOT CHECKED"]));
  return {
    template: MASONRY_SHEET_ID,
    title: `Masonry of wall ${read.wallId ?? "?"}: ${state}`,
    inputs: [{ key: "units", label: "Masonry units", unit: "1", bind: { from: "typed", value: read.units.length }, basis: "laid from the wall and its openings" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: read.code.ok ? `TMS 402-${read.code.record.edition.slice(-2)}` : "TMS 402", note: `${d ? `${d.method === "strength" ? "Strength design" : "Allowable stress design"}, ${print(d.combination)}. ` : ""}Code of Record: ${read.code.ok ? `TMS 402-${read.code.record.edition}` : print(read.code.reason)}` },
      { section: "Quantities", note: `Net, with ${waste ? `${waste.units}% units, ${waste.mortar}% mortar, ${waste.grout}% grout and ${waste.bars}% bars` : "nothing"} added to order. A cut piece takes a whole unit. Mortar is on the face shells only; bars are not taken out of the grout.` },
      { section: "Acceptance", note: print(accepted) },
      { section: "Not covered", note: MASONRY_NOT_CHECKED },
    ],
    sections: [
      { title: "Construction", headers: ["Item", "Stated"], rows: l ? [
        ["Units", `${l.unit.nominalThicknessIn} x 8 x 16 in nominal, ${thickness(l.jointIn)} joints, ${l.bond} bond (${l.unit.status})`], ...(l.bondSource ? [["Bond", `stack: ${print(l.bondSource)}`]] : []), ["Shells and webs", `${thickness(l.unit.faceShellIn)} and ${thickness(l.unit.webIn)}: ${print(l.unit.source)}`],
        ...(l.halfHigh ? [["Half-high courses", `${thickness(4)} high, tops at ${l.halfHigh.at.map((a) => (a === "top" ? "the top" : say(a * 25.4))).join(", ")}`]] : []),
        ["Grout", l.grout === "solid" ? "every cell" : "cells with bars, bond beams and lintels"], ["Classification", l.bearing.replace("_", "-")],
        ["Vertical bars", l.vertical ? `${l.preliminary ? "PRELIMINARY, chosen by nobody: " : ""}No. ${l.vertical.size} at ${say(l.vertical.spacingIn * 25.4)}, corners, ends and ${l.jambCells} each side of openings` : "NOT STATED"],
        ["Strengths", d ? `f'm ${stress(d.material.fmPsi)}, fy ${stress(d.material.fyPsi)}` : "NOT STATED"], ["Lap", l.lapIn ? say(l.lapIn * 25.4) : "NOT STATED"],
        ["Dowels", l.dowels ? `No. ${l.dowels.size}, ${say(l.dowels.embedIn * 25.4)} below and ${say(l.dowels.projectIn * 25.4)} above` : "NOT STATED"], ["Support", print(read.support.why)],
        ...(l.movementJoints ? [["Movement joints", `${movement.length ? movement.map((j) => say((j.u0 + j.u1) / 2 - read.startMm)).join(", ") : "none"} from the first face, ${thickness(l.movementJoints.widthIn)} wide, bond beam bars ${l.movementJoints.beamBars === "cut" ? "cut" : l.movementJoints.sleeveIn === undefined ? "through, sleeve NOT STATED" : `through with ${thickness(l.movementJoints.sleeveIn)} sleeves`}: ${print(l.movementJoints.source)}`]] : []),
        ...(l.steps ? [["Base steps", l.steps.map((x) => `${say(x.riseIn * 25.4)} up from ${say(x.atIn * 25.4)}`).join(", ")]] : []),
        ...(l.jointReinforcement ? [["Joint reinforcement", `every ${l.jointReinforcement.everyCourses} course${l.jointReinforcement.everyCourses > 1 ? "s" : ""}, ${thickness(l.jointReinforcement.wireIn)} side wires ${thickness(l.jointReinforcement.widthIn)} wide, ${thickness(l.jointReinforcement.lapIn)} laps, not counted for strength: ${print(l.jointReinforcement.product)}`]] : []),
        ...(read.support.id && read.quantities.weightLb !== null ? [["Service weight", `${weight(read.quantities.weightLb)}, ${metric ? metricText(measure(read.quantities.facePsf ?? 0, "psf")) : `${tenth(read.quantities.facePsf ?? 0)} psf`}`]] : []),
      ] : [["-", "NOT STATED"]] },
      { title: "Lintels and bond beams", headers: ["Mark", "Over", "Course", "Length", "Bars", "Bearing"], rows: [
        ...read.lintels.map((p) => [p.lintelMark ?? "-", print(p.mark), `${nth(p.z0) + 1}${p.depthIn > 8 ? ` to ${nth(p.z1)}` : ""}`, say(p.u1 - p.u0), p.bars ? bars(p.bars) : `precast: ${print(p.made.type === "precast" ? p.made.product : "")}`, `${p.bearingIn.map((b) => say(b * 25.4)).join(", ")}`]),
        ...read.bondBeams.map((b) => [`Bond beam ${b.key.slice(2)}`, "-", String(b.course), b.runs.map(([s, e]) => say(e - s)).join(", "), bars(b.bars), b.broken ? "BROKEN" : b.continuous ? "continuous" : "to movement joints"]),
        ...(read.lintels.length + read.bondBeams.length ? [] : [["-", "-", "-", "-", "-", "none"]]),
      ] },
      ...(read.junctions.length ? [{ title: "Junctions with other walls", headers: ["Wall", "At", "Made", "Laid", "Bars or joint"], rows: read.junctions.map((j) => [print(j.otherId), j.where === "face" ? "face" : `${j.where} of this wall`, j.how === "undecided" ? "NOT STATED" : j.how, j.laid ? (j.countedOn ? `with ${print(j.countedOn)}` : "here") : j.how === "undecided" ? "NO" : "DESCRIBED ONLY",
        j.bars ? `${j.bars} bent, ${say(j.barFt * 304.8)}` : j.jointFt ? `open joint, ${say(j.jointFt * 304.8)}` : j.laid ? "-" : print(j.detail || "-")]) }] : []),
      { title: "Strength and service", headers: ["Part", "Check", "Section", "Ratio", "Result"], rows: read.design.length ? [...groupRows(false), ...read.design.filter((r) => !r.result).map((r) => [print(r.target), "-", "-", "-", "NOT CHECKED"])] : [["-", "-", "-", "-", "NO LOADS STATED"]] },
      { title: "Detailing", headers: ["Part", "Limit", "Section", "Ratio", "Result"], rows: groupRows(true).length ? groupRows(true) : [["-", "-", "-", "-", "NOT CHECKED"]] },
      { title: "Worked out elsewhere", headers: ["Item", "Status", "Where"], rows: read.items.length ? read.items.map((i) => [i.label, i.status === "stated" ? "STATED" : i.status === "worked" ? "CHECKED HERE" : "OPEN", print(i.why)]) : [["-", "-", "-"]] },
      { title: "Units", headers: ["Unit", "Nominal size, in", "In the wall", "To order"], rows: q.units.map((u) => [u.kind, u.sizeIn, String(u.pieces), String(u.toOrder)]) },
      { title: "Bars, mortar and grout", headers: ["Item", "Net", "Laps", "To order"], rows: [
        ...q.bars.map((b) => [`No. ${b.size} bars`, say(b.lengthFt * 304.8), b.laps ? `${b.laps}, ${say(b.lapFt * 304.8)}` : "none", `${say(b.toOrderFt * 304.8)}, ${weight(b.weightLb)} net`]),
        ["Mortar", volume(q.mortarFt3), "-", volume(q.mortarToOrderFt3)], ["Grout", volume(q.groutFt3), "-", volume(q.groutToOrderFt3)], ...(q.joints.count ? [["Movement joints", `${q.joints.count}, ${say(q.joints.lengthFt * 304.8)}`, q.joints.sleeves ? `${q.joints.sleeves} sleeves` : "-", say(q.joints.lengthFt * 304.8)]] : []), ...(q.jointReinforcement ? [["Joint reinforcement", say(q.jointReinforcement.lengthFt * 304.8), q.jointReinforcement.laps ? `${q.jointReinforcement.laps}, ${say(q.jointReinforcement.lapFt * 304.8)}` : "none", say(q.jointReinforcement.toOrderFt * 304.8)]] : []), ...(q.anchors ? [["Anchor bolts", String(q.anchors), "-", String(q.anchors)]] : []),
      ] },
      ...(l?.veneer ? [{ title: "Veneer: not part of the wall's strength or weight", headers: ["Item", "Stated", "Laid"], rows: [
        ["Units", `${[l.veneer.unit.thicknessIn, l.veneer.unit.highIn, l.veneer.unit.lengthIn].map(thickness).join(" x ")}, ${thickness(l.veneer.jointIn)} joints, on the ${l.veneer.side}: ${print(l.veneer.unit.source)}`, read.veneer ? `${read.veneer.quantities.whole} whole, ${read.veneer.quantities.half} half, ${read.veneer.quantities.cut} cut, ${read.veneer.quantities.toOrder} to order, ${metric ? metricText(measure(read.veneer.quantities.areaFt2, "ft²")) : `${tenth(read.veneer.quantities.areaFt2)} sq ft`}` : "NONE"],
        ["Cavity", `${thickness(l.veneer.cavityIn)}`, "-"], ["Mortar", "full beds and heads", read.veneer ? volume(read.veneer.quantities.mortarFt3) : "-"],
        ["Ties", `${print(l.veneer.ties.product)}, ${thickness(l.veneer.ties.acrossIn)} across, ${thickness(l.veneer.ties.upIn)} up, ${l.veneer.ties.attachment === "bed_joint" ? "in the bed joints" : "fastened to the face"}`, String(read.veneer?.quantities.ties ?? 0)],
        ["Ties at edges", l.veneer.ties.edges ? `within ${thickness(l.veneer.ties.edges.withinIn)}, ${thickness(l.veneer.ties.edges.apartIn)} apart: ${print(l.veneer.ties.edges.source)}` : "NOT STATED", l.veneer.ties.edges ? `${read.veneer?.quantities.edgeTies ?? 0} of those` : "-"],
        ["Carried by", print(l.veneer.support), read.veneer?.quantities.weightLb == null ? "weight NOT STATED" : weight(read.veneer.quantities.weightLb)], ...(l.veneer.overOpenings || read.lintels.length ? [["Over openings", l.veneer.overOpenings ? print(l.veneer.overOpenings) : "NOT STATED", "-"]] : []),
        ["Flashing and weeps", l.veneer.flashing ? `${(l.veneer.flashing.at ?? ["base", "heads"]).join(", ")}${l.veneer.flashing.damIn ? `, ends up ${thickness(l.veneer.flashing.damIn)}` : ""}: ${print(l.veneer.flashing.detail)}` : "NOT STATED", read.veneer?.quantities.flashingFt ? `${say(read.veneer.quantities.flashingFt * 304.8)}, ${read.veneer.quantities.weeps} weeps, ${read.veneer.quantities.endDams} end dams` : "-"],
        ...(l.veneer.jointsAt?.length ? [["Movement joints", l.veneer.jointsAt.map((x) => say(x * 25.4)).join(", "), read.veneer ? say(read.veneer.quantities.jointFt * 304.8) : "-"]] : []),
      ] }] : []),
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? read.findings.slice(0, 30).map((f) => [f.severity, print(f.message)]) : [["-", "none"]] },
    ],
    result: { key: "units", label: "Masonry units (a schedule, not a finding of compliance)" },
  };
}

export const MASONRY_WALL_SHEET: CalcSheetTemplateRow = { id: MASONRY_SHEET_ID, label: "Masonry wall schedule and checks", discipline: "structure", subjectKinds: ["component"], build: (model, request) => masonryWallSheet(model, request) };
export const MASONRY_WALL_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: MASONRY_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isMasonryWall(el)) return false;
    out.add(el.id);
    for (const dep of masonryWallOf(elements, el)?.dependsOn ?? []) {
      const other = elements[dep];
      if (other) out.add(other.id);
    }
    return true;
  },
  couldRead: (elements, id, candidate) => isMasonryWall(elements[id]) && ["wall", "opening", "component", "determination"].includes(candidate.kind),
};
