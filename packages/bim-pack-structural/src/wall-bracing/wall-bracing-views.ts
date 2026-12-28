// SPDX-License-Identifier: Apache-2.0
import { isCodeRecordOf } from "../code-record";
import { lengthText, unitSystemOf, wallBodyProfile, type ClassPlanGraphicsRow, type ClassSolidsRow, type ModelState, type PlanGraphic, type SectionGraphic, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { CONNECTOR_CLASS } from "../connectors/connector-settings";
import { feetIn } from "../feet-text";
import { isFoundationType } from "../foundation-types";
import { LATERAL_SYSTEM_CLASS } from "../lateral/lateral-settings";
import { isWallFooting } from "../stem-walls";
import { readWoodDesignRecord } from "../wood-design/design-record";
import { WALL_FRAMING_CLASS } from "../wood-framing/wall-framing-settings";
import type { Factor } from "./bracing-rules";
import { isPortal, needsConstruction, type PanelConstruction } from "./panel-construction";
import { onLine, wallBracingOf, type BracedPanel } from "./wall-bracing-from-model";
import { BRACING_METHODS, isWallBracing, WALL_BRACING_CLASS } from "./wall-bracing-settings";

/** Braced wall lines on their story's plan: each line dash-dot with its name, each counted panel heavy with its method and length. No body in 3D: the panels are the walls. */
export const WALL_BRACING_BODY: ClassSolidsRow = { classId: WALL_BRACING_CLASS, label: "Wall bracing", solids: () => [] };
const FT = 304.8;
const IN = 25.4;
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
      const p = (t: number, v: number): Vec2 => onLine(l.frame, t, v);
      const past = 2 * FT;
      const across = (read?.lines ?? []).filter((o) => o.levelId === l.levelId && o.dir === l.dir).map((o) => o.at);
      const side = l.at < (Math.min(...across) + Math.max(...across)) / 2 ? -1 : 1;
      out.push({ form: "line", a: p(l.from - past, l.at), b: p(l.to + past, l.at), pen: "thin", dash: "center" });
      text(p(l.from - past - 1.5 * FT, l.at), `BWL ${l.id}`, true);
      for (const s of l.panels) {
        // A narrow panel somebody meant to count and that doesn't is shown as such; an ordinary short pier isn't a panel.
        const failed = !s.counted && s.checks.some((c) => c.status !== "met") && needsConstruction(s.method);
        if (!s.counted && !failed) continue;
        out.push({ form: "line", a: s.a, b: s.b, pen: "wide", ...(failed ? { dash: "2 2" } : {}) });
        // Outside the story, past the wall and a side wall's words: a corner pier's label would cross the wall round the corner.
        const mid = p((s.t0 + s.t1) / 2, ((s.a.x + s.b.x) / 2) * l.frame.v.x + ((s.a.y + s.b.y) / 2) * l.frame.v.y + side * (l.dir === "x" ? 1.4 : 2.6) * FT);
        text(mid, `${s.method} ${lengthText(s.lengthMm, units)}`);
        if (failed) out.push({ form: "text", at: mid, text: "NOT COUNTED", heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle", bold: true, paperOffsetMm: { x: 0, y: 3 } });
      }
    }
    return out;
  },
  /** An elevation or section that looks at a braced wall: each panel's sheathing outline, what holds it, and the portal header. */
  sectionGraphics(el, ctx) {
    const read = ctx.detail === "coarse" ? null : wallBracingOf(ctx.elements, el);
    const units: UnitSystem = ctx.unitSystem ?? "imperial";
    const out: SectionGraphic[] = [];
    for (const l of read?.lines ?? []) for (const p of l.panels) {
      const w = ctx.elements[p.wallId];
      const level = ctx.elements[l.levelId];
      if (w?.kind !== "wall" || level?.kind !== "level") continue;
      const rel = (q: Vec2) => ({ u: (q.x - ctx.cutStart.x) * ctx.axis.x + (q.y - ctx.cutStart.y) * ctx.axis.y, d: (q.x - ctx.cutStart.x) * ctx.look.x + (q.y - ctx.cutStart.y) * ctx.look.y });
      const [a, b] = [rel(p.a), rel(p.b)];
      const made = read?.settings.constructions.find((c) => c.id === read.settings.lines.find((s) => s.id === l.id)?.walls.find((x) => x.wall === p.wallId && x.method === p.method)?.construction);
      if (p.alternate && made && Math.min(a.d, b.d) < 0 && Math.max(a.d, b.d) > 0 && Math.abs(a.u - b.u) < 0.1 * p.lengthMm) {
        // Cut through the panel: its sheathing toward the outside of the story, which face the strap is on, and the anchor in the footing.
        const others = (read?.lines ?? []).filter((o) => o.levelId === l.levelId && o.dir === l.dir).map((o) => o.at);
        const side = l.at < (Math.min(...others) + Math.max(...others)) / 2 ? -1 : 1;
        const outward = side * (l.frame.v.x * ctx.axis.x + l.frame.v.y * ctx.axis.y) < 0 ? -1 : 1;
        const foot = Math.max(0, ...(wallBodyProfile(w) ?? []).map((q) => q.baseMm));
        out.push(...panelSection(p, made, (a.u + b.u) / 2, level.elevationMm + foot, w.height, w.thickness, outward, units).map((graphic) => ({ graphic, depthMm: -5 })));
        continue;
      }
      if (!p.counted) continue;
      // Only a wall seen face on, within the view's depth.
      if (Math.min(a.d, b.d) < -w.thickness || Math.max(a.d, b.d) > ctx.depthMm || Math.abs(a.d - b.d) > 0.1 * p.lengthMm) continue;
      const base = Math.max(0, ...(wallBodyProfile(w) ?? []).map((q) => q.baseMm));
      // In front of the wall's face, or the wall would hide it.
      const depthMm = Math.min(a.d, b.d) - w.thickness / 2 - 5;
      const built = made;
      const [u0, u1, z] = [Math.min(a.u, b.u), Math.max(a.u, b.u), level.elevationMm + base];
      out.push(...panelElevation(p, u0, u1, z, w.height, built?.bolts?.fromEndIn, units, a.u < b.u).map((graphic) => ({ graphic, depthMm })));
      if (!isPortal(p.method) || !built?.header || !p.alternate?.stated?.headerFt) continue;
      // The header over a pair of legs, drawn once with what it takes.
      const mate = l.panels.find((q) => q.counted && q.wallId === p.wallId && q.method === p.method && Math.abs(q.t0 - p.t1 - (p.alternate?.openingMm ?? Infinity)) < 1);
      if (!mate) continue;
      const far = [rel(mate.a).u, rel(mate.b).u];
      const [h0, h1] = [Math.min(u0, ...far), Math.max(u1, ...far)];
      const top = z + p.alternate.stated.headerFt * FT;
      const under = top - built.header.depthIn * 25.4;
      const { holdDown, strap } = p.alternate.stated;
      const studs = (key: string) => /^(\d+)/.exec(p.checks.find((c) => c.key === key)?.have ?? "")?.[1];
      const anchor = /^(\d+) lb/.exec(p.checks.find((c) => c.key === "anchor")?.have ?? "")?.[1];
      const words = [
        `HEADER ${built.header.widthIn} x ${built.header.depthIn} IN NET, OVER BOTH LEGS`,
        ...(built.sheathing ? [`${built.sheathing.thicknessIn} IN SHEATHING, NAILS AT ${built.fasteners?.edgeIn ?? "-"} IN`] : []),
        [...(strap ? [`STRAP ${strap.haveLb} LB`] : []), ...(holdDown ? [`HOLD-DOWNS ${holdDown.haveLb} LB`] : []), ...(anchor ? [`ANCHORS ${anchor} LB`] : [])].join(", "),
        ...(studs("jacks") && studs("kings") ? [`${studs("jacks")} JACK AND ${studs("kings")} KING EACH SIDE, STRAP ON THE FACE OPPOSITE THE SHEATHING`] : []),
      ].filter(Boolean);
      const put = (graphic: PlanGraphic) => out.push({ graphic, depthMm: depthMm - 1 });
      put({ form: "polyline", points: [{ x: h0, y: under }, { x: h1, y: under }, { x: h1, y: top }, { x: h0, y: top }], closed: true, pen: "medium" });
      for (const [i, t] of words.entries()) put({ form: "text", at: { x: (h0 + h1) / 2, y: top - built.header.depthIn * 25.4 - 330 - i * 170 }, text: print(t), heightMm: LABEL_MM * 0.8, rotationDeg: 0, anchor: "middle", bold: false });
    }
    return out;
  },
};

/** One panel face on: x along the view, y up. */
function panelElevation(p: BracedPanel, u0: number, u1: number, z: number, wallMm: number, boltFromEndIn: number | undefined, units: UnitSystem, aFirst: boolean): PlanGraphic[] {
  const out: PlanGraphic[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number, pen: "thin" | "medium" | "wide" = "thin", dash?: string) => out.push({ form: "line", a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, pen, ...(dash ? { dash } : {}) });
  const text = (x: number, y: number, words: string, rotationDeg = 0) => out.push({ form: "text", at: { x, y }, text: print(words), heightMm: LABEL_MM * 0.8, rotationDeg, anchor: "middle", bold: false });
  const a = p.alternate?.stated;
  const portal = isPortal(p.method);
  const top = portal && a?.headerFt ? z + a.headerFt * FT : z + wallMm;
  const box = (x0: number, y0: number, x1: number, y1: number, dash?: string) => { line(x0, y0, x1, y0, "medium", dash); line(x1, y0, x1, y1, "medium", dash); line(x1, y1, x0, y1, "medium", dash); line(x0, y1, x0, y0, "medium", dash); };
  box(u0, z, u1, top, "6 2");
  const mid = (u0 + u1) / 2;
  text(mid, z + (top - z) * 0.55, `${p.method} ${lengthText(p.lengthMm, units)}`, 90);
  const known = (key: string) => p.checks.find((c) => c.key === key)?.status === "met";
  // Hold-downs at each edge, straps at the header, bolts at the plate: marks, not the devices' shapes.
  if (a?.holdDown) for (const x of [u0 + 60, u1 - 60]) { line(x, z - 150, x, z + 350, "wide"); line(x - 40, z + 350, x + 40, z + 350, "wide"); }
  // Straps only beside the opening, header to jack stud, with the studs they are on.
  const jambs = (p.alternate?.openingAt ?? []).map((end) => ((end === "a") === aFirst ? { x: u0, into: 1 } : { x: u1, into: -1 }));
  const plies = ["jacks", "kings"].reduce((sum, key) => sum + Number(/^(\d+)/.exec(p.checks.find((c) => c.key === key)?.have ?? "")?.[1] ?? 0), 0);
  for (const j of jambs) for (let k = 1; k <= plies; k++) line(j.x + j.into * k * 38, z, j.x + j.into * k * 38, top);
  if (portal && a?.strap) for (const x of jambs.map((j) => j.x + j.into * 19)) line(x, top - 600, x, top - 40, "wide", "3 1.5");
  const bolts = Number(/^(\d+)/.exec(p.checks.find((c) => c.key === "bolts")?.have ?? "")?.[1] ?? 0);
  const from = Math.min((boltFromEndIn ?? 0) * 25.4 || (u1 - u0) / 4, (u1 - u0) / 2);
  if (known("bolts")) for (let i = 0; i < bolts; i++) { const x = bolts === 1 ? mid : u0 + from + ((u1 - u0 - 2 * from) * i) / (bolts - 1); line(x, z - 180, x, z + 70, "medium"); line(x - 30, z + 50, x + 30, z + 50, "medium"); }
  return out;
}

/** One panel cut across, as built: x across the wall, y up. `outward` is the side of the story's outside. */
function panelSection(p: BracedPanel, c: PanelConstruction, u: number, z: number, wallMm: number, thick: number, outward: 1 | -1, units: UnitSystem): PlanGraphic[] {
  const out: PlanGraphic[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number, pen: "thin" | "medium" | "wide" = "thin", dash?: string) => out.push({ form: "line", a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, pen, ...(dash ? { dash } : {}) });
  const text = (x: number, y: number, words: string) => out.push({ form: "text", at: { x, y }, text: print(words), heightMm: LABEL_MM * 0.8, rotationDeg: 0, anchor: x > u ? "start" : "end", bold: false });
  const s = p.alternate?.stated;
  const d = c.details;
  const top = isPortal(p.method) && s?.headerFt ? z + s.headerFt * FT : z + wallMm;
  const face = (away: 1 | -1, gap: number) => u + outward * away * (thick / 2 + gap);
  const note = (away: 1 | -1, y: number, words: string) => { const x = face(away, 250); line(face(away, 20), y, x, y); text(x + outward * away * 40, y - 25, words); };
  if (c.sheathing) { line(face(1, 12), z, face(1, 12), top, "wide"); if (c.sheathing.faces === 2) line(face(-1, 12), z, face(-1, 12), top, "wide"); note(1, z + (top - z) * 0.5, `${c.sheathing.thicknessIn} IN SHEATHING`); }
  if (isPortal(p.method) && s?.strap && d?.strap) {
    const on = d.strap.face === "opposite_sheathing" ? -1 : 1;
    const seam = top - (c.header?.depthIn ?? 11.25) * IN;
    line(face(on, 12), seam - d.strap.onJackIn * IN, face(on, 12), seam + d.strap.onHeaderIn * IN, "wide", "3 1.5");
    line(face(-1, 0), seam, face(1, 0), seam, "medium");
    note(on, seam - 150, `STRAP ${s.strap.haveLb} LB, HEADER TO JACK`);
  }
  const f = p.alternate?.footing;
  const [width, depth] = [(f?.widthIn ?? c.foundation?.widthIn ?? 0) * IN, (f?.depthIn ?? c.foundation?.depthIn ?? 0) * IN];
  if (width && depth) {
    if (!f) for (const [x0, y0, x1, y1] of [[u - width / 2, z, u + width / 2, z], [u + width / 2, z, u + width / 2, z - depth], [u + width / 2, z - depth, u - width / 2, z - depth], [u - width / 2, z - depth, u - width / 2, z]] as const) line(x0, y0, x1, y1, "medium");
    if (c.foundation) {
      // A drawn footing is cut solid over its bars; the words give them.
      if (!f) for (const y of [z - 76, z - depth + 76]) out.push({ form: "arc", center: { x: u + outward * width * 0.3, y }, radiusMm: 9, startDeg: 0, sweepDeg: 360, pen: "wide" });
      text(u - outward * (width / 2 + 80), z - depth + 40, `FOOTING ${lengthText(width, units)} x ${lengthText(depth, units)}, NO. ${f?.topBar ?? c.foundation.topBar} TOP, NO. ${f?.bottomBar ?? c.foundation.bottomBar} BOTTOM`);
    }
  }
  const a = d?.holdDowns?.anchor;
  if (s?.holdDown) {
    const known = p.checks.find((k) => k.key === "anchor");
    // The studs and the footing are cut solid over it: a leader from the foot of the wall and its words stand for it.
    note(-1, z + 200, `HOLD-DOWN ${s.holdDown.haveLb} LB, ANCHOR ${known?.have ? (/^\d+ lb/.exec(known.have)?.[0] ?? "").toUpperCase() : "UNRESOLVED"}${a && "embedIn" in a ? `, ${a.embedIn} IN DEEP` : ""}`);
  }
  if (!p.counted) text(u + outward * (thick / 2 + 290), top + 120, `${p.method} NOT COUNTED`);
  return out;
}

export const WALL_BRACING_SHEET_ID = "struct.wall_bracing_schedule";
const factorsText = (f: readonly Factor[], units: UnitSystem) => print(feetIn(f.filter((x) => x.factor !== 1).map((x) => `${x.what} ${Math.round(x.factor * 1000) / 1000}`).join("; ") || "1.0", units));
const STANDING_WORD = { checked: "checked", fails: "FAILS", not_verified: "NOT VERIFIED", not_applicable: "-" } as const;
/** One row for the panels, and the items, that are alike: the lines they are on, then the rest. */
function alike<T>(rows: readonly T[], line: (row: T) => string, rest: (row: T) => string[]): { readonly lines: string; readonly n: number; readonly cells: string[] }[] {
  const by = new Map<string, { readonly on: Set<string>; n: number; readonly cells: string[] }>();
  for (const row of rows) { const cells = rest(row); const k = JSON.stringify(cells); const had = by.get(k) ?? { on: new Set<string>(), n: 0, cells }; had.on.add(line(row)); had.n += 1; by.set(k, had); }
  return [...by.values()].map(({ on, n, cells }) => ({ lines: [...on].join(", "), n, cells }));
}
const knownOf = (panels: readonly BracedPanel[]): string[][] =>
  alike(panels, (p) => p.lineId, (p) => [p.method, STANDING_WORD[p.standing.geometry], STANDING_WORD[p.standing.detailing], STANDING_WORD[p.standing.capacity], print(p.standing.byEngineer.join("; ") || "-")]).map((r) => [r.lines, r.cells[0] ?? "", String(r.n), ...r.cells.slice(1)]);
const constructionOf = (panels: readonly BracedPanel[]): string[][] =>
  alike(panels.flatMap((p) => p.checks.map((c) => ({ p, c }))), ({ p }) => p.lineId, ({ p, c }) => [p.method, c.what, print(c.need), print(c.have ?? "NOT STATED"), c.from ?? "-", c.status === "met" ? "OK" : c.status === "missing" ? "MISSING" : "FAILS"]).map((r) => [r.lines, ...r.cells]);
/** What fails or is missing comes first, so a long list never cuts it off, and says when it cuts anything. */
const MOST_ROWS = 100;
/** The methods whose construction rows a block prints: all, or those its `methods` option names, as "ABW, PFH". What is open is printed whatever it names, so a split never hides it. */
const printed = (rows: string[][], methods: unknown): string[][] => {
  const only = typeof methods === "string" ? methods.split(",").map((m) => m.trim()).filter((m) => Object.hasOwn(BRACING_METHODS, m)) : [];
  return only.length ? rows.filter((r) => r.at(-1) !== "OK" || only.includes(r[1] ?? "")) : rows;
};
const openFirst = (rows: string[][]): string[][] => {
  const [bad, ok] = [rows.filter((r) => r.at(-1) !== "OK"), rows.filter((r) => r.at(-1) === "OK")];
  const all = [...bad, ...ok];
  return all.length <= MOST_ROWS ? all : [...all.slice(0, MOST_ROWS), ["-", "-", `${all.length - MOST_ROWS} more items not shown`, "-", "-", "-", bad.length > MOST_ROWS ? "SEE FINDINGS" : "OK"]];
};
export function wallBracingSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const read = el && isWallBracing(el) ? wallBracingOf(model.elements, el, unitSystemOf(model)) : null;
  if (!el || !read) return { refused: "Pick a wall bracing set for this block." };
  const units = unitSystemOf(model);
  const ft = (v: number | null) => (v === null ? "-" : lengthText(v * FT, units));
  const b = read.settings.basis;
  const levelName = (id: string) => { const l = model.elements[id]; return l?.kind === "level" ? l.name : id; };
  const alternates = read.lines.flatMap((l) => l.panels.filter((p) => p.alternate && (p.counted || p.alternate.problem || p.checks.some((c) => c.status !== "met")))).slice(0, 60);
  const open = read.lines.filter((l) => l.status !== "ok" && l.status !== "engineered").length;
  const built = read.lines.flatMap((l) => l.panels.filter((p) => p.checks.some((c) => c.status !== "missing") || p.alternate));
  const construction = built.length ? [{ title: "Panel construction against the code", headers: ["Lines", "Method", "Item", "Least asked", "Have", "From", "Status"], rows: openFirst(printed(constructionOf(built), request.options?.methods)).map((r) => r.map((cell, i) => (i === 3 || i === 4 ? feetIn(cell, units) : cell))) }] : [];
  const figures = built.length ? [{ section: "Figures R602.10.6.1 to R602.10.6.4, Table R602.10.4", note: "Sheathing, nailing, header, studs, strap, hold-downs, anchors, bolts, footing and support, item by item, from the framing and footings where the model has them and else as stated. A panel with an item missing, short or contradicted by the model does not count." }] : [];
  // A sheet that can't take the whole list in one column prints the construction in a second block.
  const constructionOnly = request.options?.part === "construction";
  const worst = Math.max(0, ...read.lines.map((l) => (l.requiredFt === null ? 0 : l.requiredFt / Math.max(l.providedFt, 0.001))));
  return {
    template: WALL_BRACING_SHEET_ID, title: `Wall bracing ${el.id}: ${!read.record.ok ? "NOT WORKED OUT" : open || !read.complete ? `${open} LINES SHORT OR NOT WORKED OUT` : "every line has the length needed"}`,
    inputs: [{ key: "worst", label: "Greatest length needed / provided", unit: "1", bind: { from: "typed", value: Math.round(worst * 1000) / 1000 }, basis: "over every line with a length" }], lookups: [], steps: [], checks: [],
    citations: constructionOnly ? figures : [
      { section: "IRC 2021 R602.10.1 to R602.10.5", note: "Line spacing, panel locations, least lengths and the adjustment factors of Tables R602.10.3(2) and (4)." },
      { section: "Tables R602.10.3(1) and (3)", note: "Lengths before adjustment are the engineer's reading, with its source below. They are not checked against the tables." },
      { section: "IRC 2021 R602.10.6 and Table R602.10.5", note: "Portal frames and alternate panels: where each is allowed, least length, length counted. Hold-down and strap forces are the engineer's reading." },
      ...(built.some((p) => p.checks.some((c) => c.clause.startsWith("R602.10.8"))) ? [{ section: "IRC 2021 R602.10.8 and R602.10.9", note: "Panel connections and supports, as stated. Stem wall reinforcement by Figure R602.10.9 is the engineer's word." }] : []),
      ...figures,
      { section: "Not covered", note: `${[...new Set(built.flatMap((p) => p.standing.notVerified))].join("; ") || "nothing on these lines beyond the findings below"}. No pass is given for these.` },
    ],
    sections: constructionOnly ? construction : [
      { title: "Basis (stated)", headers: ["Item", "Value", "Source"], rows: [
        ["Code of Record", print(read.record.ok ? `IRC ${read.record.record.edition}` : "NOT CONFIRMED"), print(read.record.ok ? read.record.record.source : read.record.reason)],
        ["Dwelling", b?.dwelling.kind ?? "NOT STATED", print(b?.dwelling.source ?? "-")],
        ["Wind", b ? `${b.wind.mph} mph, exposure ${b.wind.exposure}` : "NOT STATED", print(b?.wind.source ?? "-")],
        ["Seismic Design Category", b?.seismic.sdc ?? "NOT STATED", print(b?.seismic.source ?? "-")],
        ["Uplift load path", print(b?.upliftPath?.text ?? "NOT STATED"), print(b?.upliftPath?.source ?? "-")],
      ] },
      { title: "Braced wall lines", headers: ["Line", "Story", "Length", "Spacing", "Needed", "Governs", "Provided", "Status"], rows: read.lines.map((l) => [l.id, print(levelName(l.levelId)), lengthText(l.to - l.from, units), l.spacingMm === null ? "-" : lengthText(l.spacingMm, units), ft(l.requiredFt), l.governs ?? "-", ft(l.providedFt), l.status === "ok" ? "OK" : l.status === "engineered" ? "DESIGNED" : l.status === "short" ? "SHORT" : "NOT WORKED OUT"]) },
      { title: "Length before adjustment, and factors", headers: ["Line", "Table", "Read as", "Factors other than 1", "Adjusted", "Source"], rows: read.settings.lines.flatMap((s) => { const l = read.lines.find((x) => x.id === s.id); return [
        ...(s.wind ? [[s.id, "Wind", ft(s.wind.ft), factorsText(l?.windFactors ?? [], units), ft(l?.windFt ?? null), print(s.wind.source)]] : []),
        ...(s.seismic ? [[s.id, "Seismic", ft(s.seismic.ft), factorsText(l?.seismicFactors ?? [], units), ft(l?.seismicFt ?? null), print(s.seismic.source)]] : []),
      ]; }) },
      { title: "Braced wall panels", headers: ["Line", "Wall", "Method", "Length", "Counts for", "Note"], rows: read.lines.flatMap((l) => l.panels.map((p) => [l.id, p.wallId, print(BRACING_METHODS[p.method]), lengthText(p.lengthMm, units), p.counted ? lengthText(p.creditMm, units) : "not counted", print(p.why ?? "-")])).slice(0, 120) },
      ...(alternates.length ? [{ title: "Portal frames and alternate panels (R602.10.6)", headers: ["Line", "Method", "Length", "Least", "Opening", "Header top", "Hold-down, lb", "Strap, lb", "Counts"], rows: alternates.map((p) => { const a = p.alternate; const s = a?.stated; const pair = (x?: { readonly needLb: number; readonly haveLb: number }) => (x ? `${x.needLb} needed, ${x.haveLb} stated` : "-"); return [
        p.lineId, p.method, lengthText(p.lengthMm, units), a?.leastIn ? lengthText(a.leastIn * 25.4, units) : "-", a?.openingMm ? lengthText(a.openingMm, units) : "-", ft(s?.headerFt ?? null), pair(s?.holdDown), pair(s?.strap), p.counted ? lengthText(p.creditMm, units) : "NO"]; }) }] : []),
      ...(built.length ? [
        { title: "What is known of each panel", headers: ["Lines", "Method", "Panels", "Geometry", "Detailing", "Capacity", "Stated by the engineer"], rows: knownOf(built).slice(0, 60) },
        ...construction,
      ] : []),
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
  couldRead: (elements, id, candidate) => isWallBracing(elements[id]) && (candidate.kind === "determination" ? isCodeRecordOf(candidate, "irc") : candidate.kind === "wall" || candidate.kind === "opening" || (candidate.kind === "component" && (candidate.classId === WALL_FRAMING_CLASS || candidate.classId === LATERAL_SYSTEM_CLASS || candidate.classId === CONNECTOR_CLASS || isWallFooting(candidate))) || isFoundationType(candidate) || readWoodDesignRecord(candidate) !== null),
};
