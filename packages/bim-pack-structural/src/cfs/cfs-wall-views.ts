// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { cfsHeaderSchema, checkCfsHeader } from "./cfs-built-up";
import { selectedProduct } from "./cfs-catalog";
import { productEvidence } from "./cfs-product-check";
import { sheetClauses } from "./cfs-edition";
import { cfsGross } from "./cfs-section";
import { cfsFasteners } from "./cfs-fasteners";
import { CFS_NOT_CHECKED } from "./cfs-calcs";
import { cfsSolids, cfsStrapPieces, cfsStrapSolids, cfsWallOf, type CfsWallRead } from "./cfs-wall-from-model";
import { cfsCutList, type CfsCutRow } from "./cfs-wall-members";
import type { CfsAssembledHeader } from "./cfs-wall-systems";
import { CFS_GUEST_KEYS, CFS_WALL_CLASS, cfsGuestValues, drawnSection, isCfsWall } from "./cfs-wall-settings";

/**
 * What a steel wall framing set draws and prints. In 3D each member is its
 * thin web, flanges and lips, with the punchouts open, so a pipe through a
 * punchout is clear and one through steel is not.
 */

export const CFS_WALL_BODY: ClassSolidsRow = {
  classId: CFS_WALL_CLASS, label: "Steel wall framing",
  solids(el, ctx) {
    const read = cfsWallOf(ctx.elements, el);
    const shapes = read ? cfsSolids(read) : [];
    const straps = read ? cfsStrapSolids(read) : [];
    return [
      ...shapes.map((s): ClassSolidPart => ({ shape: { form: "prism", category: "structure", role: "architecture", outline: [...s.outline], z0: ctx.floorMm + s.z0, z1: ctx.floorMm + s.z1 } })),
      ...straps.map((s): ClassSolidPart => ({ shape: { form: "prisms", category: "structure", role: "architecture", blocks: [{ outline: [...s.outline], z0: ctx.floorMm + s.z0, z1: ctx.floorMm + s.z1, tilt0: s.tilt0, tilt1: s.tilt1 }] } })),
    ];
  },
};

/** The full-height members a plan cuts, each as its C. */
export const CFS_WALL_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: CFS_WALL_CLASS, label: "Steel wall framing",
  planGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : cfsWallOf(ctx.elements, el);
    if (!read) return [];
    const out: PlanGraphic[] = [];
    for (const m of read.members) {
      const at = (u: number, v: number): Vec2 => read.toPlan(u, v);
      if (m.role === "bottom_track") out.push({ form: "polyline", points: [at(m.u0, m.v0), at(m.u1, m.v0), at(m.u1, m.v1), at(m.u0, m.v1)], closed: true, pen: "thin" });
      else if (["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "jack_stud"].includes(m.role)) {
        // Web first, then which side the lips are on.
        const web = m.boxes[0];
        const open = web && web.u0 <= m.u0 + 0.1 ? m.u1 : m.u0;
        const back = open === m.u1 ? m.u0 : m.u1;
        const lip = Math.min(13, (m.v1 - m.v0) / 4);
        out.push({ form: "polyline", points: [at(open, m.v0 + lip), at(open, m.v0), at(back, m.v0), at(back, m.v1), at(open, m.v1), at(open, m.v1 - lip)], closed: false, pen: "cut" });
      }
    }
    // A braced panel: a line along its face, and a mark across each end where a hold-down stands.
    const track = read.members.find((m) => m.role === "bottom_track");
    for (const p of track ? read.panels : []) {
      const v = (track?.v1 ?? 0) + 40;
      out.push({ form: "polyline", points: [read.toPlan(p.fromMm, v), read.toPlan(p.toMm, v)], closed: false, pen: "cut" });
      for (const u of [p.fromMm, p.toMm]) out.push({ form: "polyline", points: [read.toPlan(u, v - 30), read.toPlan(u, v + 30)], closed: false, pen: "cut" });
    }
    return out;
  },
};

/** A guest gets the sizes and spacings the members are laid from, with a selected product's own where they differ. No load, strength, source, maker or product name. */
export const CFS_WALL_PLAY_VALUES: PlayValuesRow = {
  id: "structural.cfs_wall_framing", keys: [],
  forClass: { classId: CFS_WALL_CLASS, keys: CFS_GUEST_KEYS, read: cfsGuestValues },
};

export interface CfsTakeoffRow { readonly designation: string; readonly pieces: number; readonly lengthMm: number; readonly weightLb: number | null }

/** Pieces, length and weight of each designation. Net lengths, a diagonal strap's between the corners of its bay: no stock length, waste or fasteners. */
export function cfsTakeoff(read: CfsWallRead): CfsTakeoffRow[] {
  const rows = new Map<string, CfsTakeoffRow>();
  for (const m of read.members) {
    const p = drawnSection(read.settings, m.designation);
    const perFt = p.ok ? cfsGross(p.shape).weightLbPerFt : null;
    const was = rows.get(m.designation);
    rows.set(m.designation, {
      designation: m.designation, pieces: (was?.pieces ?? 0) + 1, lengthMm: (was?.lengthMm ?? 0) + m.lengthMm,
      weightLb: perFt === null ? null : (was?.weightLb ?? 0) + (perFt * m.lengthMm) / 304.8,
    });
  }
  for (const x of cfsStrapPieces(read)) {
    const [was, length] = [rows.get(x.designation), x.count * x.lengthMm];
    rows.set(x.designation, { designation: x.designation, pieces: (was?.pieces ?? 0) + x.count, lengthMm: (was?.lengthMm ?? 0) + length, weightLb: (was?.weightLb ?? 0) + (x.weightLbPerFt * length) / 304.8 });
  }
  return [...rows.values()].sort((a, b) => a.designation.localeCompare(b.designation));
}

/** Every piece to cut, the diagonal straps last. */
export const cfsWallCutList = (read: CfsWallRead): readonly (Omit<CfsCutRow, "role"> & { readonly role: string })[] =>
  [...cfsCutList(read.members), ...cfsStrapPieces(read).map((x) => ({ designation: x.designation, role: "diagonal_strap", lengthMm: Math.round(x.lengthMm), count: x.count }))];

export const CFS_SHEET_ID = "struct.cfs_wall_schedule";
const pretty = (role: string) => role.replace(/_/g, " ");

/** The web of a header at its jacks. The strength is worked out by both methods. The load is the wall's own, for its own method. */
function headerAtJacks({ target, input, pressed, checks }: CfsAssembledHeader, say: (mm: number) => string): string[] {
  const own = checks.find((c) => c.key === "end");
  const strength = (method: "ASD" | "LRFD"): string => {
    const r = checkCfsHeader(cfsHeaderSchema.parse({ ...input, method }));
    const held = "refused" in r ? null : r.checks.find((c) => c.key === "end")?.capacity ?? null;
    return held === null ? "NOT CHECKED" : `${Math.round(held)} lb`;
  };
  const clear = input.concentrated?.clearIn;
  return [
    print(target.replace(/^Header at |, as assembled$/g, "")), input.assembly === "box" ? "box" : "back to back", clear === undefined ? "none" : clear <= 0 ? "over the jack" : `${say(clear * 25.4)}${pressed ? ", under 1.5 webs" : ""}`,
    input.assembly === "box" || !pressed ? "not asked" : input.webShare ? `half to each web: ${print(input.webShare.source)}` : "NOT STATED",
    own?.demand == null ? "-" : `${Math.round(own.demand)} lb (${input.method})`, strength("ASD"), strength("LRFD"),
  ];
}

/** Only the wall's assembled headers: every check with its load and strength, and what is open. */
function headersOnly(read: CfsWallRead, webs: CalcSheetSpec["sections"], accepted: string): CalcSheetSpec {
  const rows = read.design.filter((r) => read.assembled.some((h) => h.target === r.target));
  const open = rows.flatMap((r) => r.checks.filter((c) => c.status === "not_checked" || c.status === "unsupported"));
  const why = [...new Set(open.map((c) => c.how))].map((how) => [print([...new Set(open.filter((c) => c.how === how).map((c) => c.label))].join("; ")), print(how)]);
  const state = rows.some((r) => r.status === "over") ? "OVER STRENGTH" : rows.every((r) => r.status === "ok") ? "every header check passes" : "INCOMPLETE";
  const amount = (v: number | null, unit: string) => (v === null ? "-" : unit === "1" ? v.toFixed(2) : `${v < 10 ? v.toFixed(2) : Math.round(v)} ${unit === "lbf" ? "lb" : unit === "lbf.ft" ? "lb-ft" : unit}`);
  return {
    template: CFS_SHEET_ID, title: `Headers of wall ${read.wallId ?? "?"}: ${state}`,
    inputs: [{ key: "headers", label: "Headers checked as assembled", unit: "1", bind: { from: "typed", value: rows.length }, basis: `${state}; the wall's framing is ${accepted}` }],
    lookups: [], steps: [], checks: [], citations: [{ section: sheetClauses(read.editions, "wall") }],
    sections: [
      ...(webs ?? []),
      { title: "Header checks", headers: ["Check", "Load", "Strength", "Ratio", "Result"], rows: rows.flatMap((r) => r.checks.map((c) => [rows.length > 1 ? print(`${r.target}: ${c.label}`) : print(c.label), amount(c.demand, c.unit), amount(c.capacity, c.unit), c.ratio === null ? "-" : c.ratio.toFixed(2), c.status === "ok" ? "OK" : c.status === "over" ? "OVER" : "NOT CHECKED"])) },
      { title: "Open items", headers: ["Item", "Why"], rows: why.length ? why : [["-", "none"]] },
    ],
    result: { key: "headers", label: "Headers checked as assembled (not a finding of compliance)" },
  };
}

export function cfsWallSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? cfsWallOf(model.elements, el, units) : null;
  if (!el || !read) return { refused: "Pick a steel wall framing set for this block." };
  const part = request.options?.part;
  if (part !== undefined && part !== "headers") return { refused: "This block prints the whole schedule, or part: headers." };
  if (part === "headers" && !read.assembled.length) return { refused: "This wall has no header checked as assembled. State systems.header." };
  const l = read.settings.layout;
  const d = read.settings.design;
  const say = (mm: number) => lengthText(mm, units);
  const state = !read.complete ? "INCOMPLETE" : read.engineering === "over" ? "OVER STRENGTH" : read.engineering === "complete" ? "every member and item settled" : "strength not fully checked";
  const accepted = read.choice === "current" ? (read.unresolved.length ? `ACCEPTED WITH ${read.unresolved.length} OPEN: ${read.despite ?? "no reason given"}` : "accepted for these loads") : read.choice === "stale" ? read.findings.some((f) => f.code === "choice-corrected") ? "ACCEPTED BEFORE A HEADER STRENGTH WAS CORRECTED: CHECK IT AGAIN" : "ACCEPTED FOR OTHER LOADS, GEOMETRY OR EDITIONS" : "not accepted";
  const screws = cfsFasteners(read);
  const made = (designation: string) => { const x = selectedProduct(read.settings.products, designation); return x ? `${print(designation)}, ${print(x.maker)}${x.productId ? ` ${print(x.productId)}` : ""} (${print(productEvidence(x))})` : print(designation); };
  const webs = read.assembled.length ? [{ title: "Header webs at the jacks (S100 G5)", headers: ["Header", "Built as", "Nearest load, clear", "Split of the load", "Load", "Holds, ASD", "Holds, LRFD"], rows: read.assembled.map((h) => headerAtJacks(h, say)) }] : [];
  if (part === "headers") return headersOnly(read, webs, print(accepted));
  return {
    template: CFS_SHEET_ID,
    title: `Steel framing of wall ${read.wallId ?? "?"}: ${state}`,
    inputs: [{ key: "pieces", label: "Pieces", unit: "1", bind: { from: "typed", value: read.members.length }, basis: "worked out from the wall and its openings" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Section sizes", note: "Dimensions follow the designation, with the trade's usual lip and bend radius unless a maker's are entered." },
      { section: sheetClauses(read.editions, "wall"), note: !read.code.ok ? print(read.code.reason) : `${d ? `${d.method}, ${print(d.combination)}. ` : ""}${d?.directStrength ? "Studs, kings, jacks and headers by the Direct Strength Method, the rest by the Effective Width Method" : "Effective Width Method"}. Punchout effects are included where punchouts are stated.` },
      { section: "Not covered", note: CFS_NOT_CHECKED },
    ],
    sections: [
      { title: "Framing", headers: ["Item", "Stated"], rows: l ? [
        ["Studs", `${made(l.stud)} at ${say(l.spacingMm)}`], ["Track", made(l.track)], ["Acceptance", print(accepted)], ["Classification", pretty(l.bearing)], ["Coating", l.coating ? print(l.coating) : "NOT STATED"],
        ["Bracing", l.bridging ? `${l.bridging.kind} bridging, rows ${say(read.bracedMm)} apart at most, ${read.settings.design?.bracing ? "checked as bracing" : "NOT COUNTED AS BRACING"}` : "none stated"], ["Top slip gap", say(l.slipGapMm)],
      ] : [["-", "NOT STATED"]] },
      { title: "Member checks", headers: ["Members", "Section", "Governs", "Ratio", "Result"], rows: read.design.length ? read.design.map((r) => {
        const worst = [...r.checks].sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1))[0];
        return [print(r.target), r.designation, worst?.ratio != null ? worst.label : "-", worst?.ratio != null ? worst.ratio.toFixed(2) : "-", r.status === "ok" ? "OK" : r.status === "over" ? "OVER" : "NOT CHECKED"];
      }) : [["-", "-", "-", "-", "NO LOADS STATED"]] },
      ...(read.panels.length ? [{ title: "Braced panels", headers: ["Panel", "From", "To", "Made of", "Shear", "Hold-down each end", "Result"], rows: read.panels.map((p) => [print(p.name), say(p.fromMm), say(p.toMm), print(p.made), `${Math.round(p.shearLb)} lb`, p.holdDownLb === null ? "-" : `${Math.round(p.holdDownLb)} lb`, p.status === "ok" ? "OK" : p.status === "over" ? "OVER" : "NOT CHECKED"]) }] : []),
      ...webs,
      { title: "Items beyond the members", headers: ["Item", "Where it is settled"], rows: read.items.length ? read.items.map((i) => [print(i.label), i.status === "worked_out" ? `Worked out here: ${i.why}` : i.status === "stated" ? `Stated elsewhere: ${print(i.why)}` : "NOT SETTLED"]) : [["-", "-"]] },
      { title: "Cut list", headers: ["Section", "Use", "Length", "Pieces"], rows: cfsWallCutList(read).map((c) => [print(c.designation), pretty(c.role), say(c.lengthMm), String(c.count)]) },
      { title: "Takeoff (net)", headers: ["Section", "Pieces", "Total length", "Weight"], rows: cfsTakeoff(read).map((r) => [print(r.designation), String(r.pieces), say(r.lengthMm), r.weightLb === null ? "-" : `${Math.round(r.weightLb)} lb`]) },
      ...(screws.rows.length ? [{ title: "Screws (a count, not a connection check)", headers: ["Use", "Screw", "Net", "To order"], rows: screws.rows.map((r) => [print(r.use), print(r.screw), String(r.net), String(r.order)]) }] : []),
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? [...read.findings.slice(0, 30).map((f) => [f.severity, print(f.message)]), ...(read.findings.length > 30 ? [["-", `AND ${read.findings.length - 30} MORE`]] : [])] : [["-", "none"]] },
    ],
    result: { key: "pieces", label: "Pieces of steel framing (a schedule, not a finding of compliance)" },
  };
}

export const CFS_WALL_SHEET: CalcSheetTemplateRow = { id: CFS_SHEET_ID, label: "Steel wall framing schedule and checks", discipline: "structure", subjectKinds: ["component"], build: (model, request) => cfsWallSheet(model, request) };
export const CFS_WALL_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CFS_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isCfsWall(el)) return false;
    out.add(el.id);
    for (const dep of cfsWallOf(elements, el)?.dependsOn ?? []) {
      const other = elements[dep];
      if (other) out.add(other.id);
    }
    return true;
  },
  couldRead: (elements, id, candidate) => isCfsWall(elements[id]) && ["wall", "opening", "component", "determination"].includes(candidate.kind),
};
