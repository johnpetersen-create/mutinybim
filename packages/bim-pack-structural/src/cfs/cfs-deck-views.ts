// SPDX-License-Identifier: Apache-2.0
import { lengthText, pitchText, surfaceFaceRow, unitSystemOf, type BimElement, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type ModelState, type PlanGraphic, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { selectedProduct } from "./cfs-catalog";
import { productEvidence } from "./cfs-product-check";
import { sheetClauses } from "./cfs-edition";
import { cfsDeckFasteners } from "./cfs-deck-fasteners";
import { braceSpacing, cfsDeckDrawing, cfsDeckOf, type CfsDeckRead } from "./cfs-deck-from-model";
import { cfsDeckCutList, type CfsDeckCutRow } from "./cfs-deck-members";
import {
  CFS_FLOOR_CLASS, CFS_ROOF_CLASS, CFS_TRUSS_LOADS, cfsDeckGuestKeys, cfsDeckGuestRecord, cfsDeckKind, drawnDeckDimensions, drawnDeckSection, isCfsDeck, readCfsDeckSettings, type CfsDeckKind,
} from "./cfs-deck-settings";
import { cfsGross, designationKey, STEEL_LB_PER_IN3, type CfsEnteredDimensions } from "./cfs-section";
import type { CfsTakeoffRow } from "./cfs-wall-views";

/**
 * What a steel floor or roof framing set draws and prints. In 3D, sections and
 * elevations each member is its web, flanges and lips. A plan shows the two
 * edges of each member and a line for the inside of its web, so which way it
 * faces can be read. Saved as parts, a set draws nothing: the parts are the framing.
 */

const LABEL: Readonly<Record<CfsDeckKind, string>> = { floor: "Steel floor framing", roof: "Steel roof framing" };

export const CFS_DECK_BODIES: readonly ClassSolidsRow[] = ([["floor", CFS_FLOOR_CLASS], ["roof", CFS_ROOF_CLASS]] as const).map(([kind, classId]) => ({
  classId, label: LABEL[kind],
  solids: (el, ctx) => cfsDeckDrawing(ctx.elements, el).map((m): ClassSolidPart => ({
    shape: { form: "prisms", category: "structure", role: "architecture", blocks: m.pieces.map((p) => ({ outline: [...p.outline], z0: p.z0, z1: p.z1, ...(p.tilt ? { tilt0: p.tilt, tilt1: p.tilt } : {}) })) },
  })),
}));

export const CFS_DECK_PLAN_GRAPHICS: readonly ClassPlanGraphicsRow[] = ([["floor", CFS_FLOOR_CLASS], ["roof", CFS_ROOF_CLASS]] as const).map(([kind, classId]) => ({
  classId, label: LABEL[kind],
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const out: PlanGraphic[] = [];
    for (const m of cfsDeckDrawing(ctx.elements, el)) {
      // A post is a cut C; the rest are seen from above, with the web hidden under the top flange.
      if (m.role === "post") { for (const p of m.pieces) out.push({ form: "polyline", points: [...p.outline], closed: true, pen: "cut" }); continue; }
      out.push({ form: "polyline", points: [...m.outline], closed: true, pen: "thin" });
      const [web] = m.pieces;
      if (m.role === "strap" || m.role === "valley_plate" || !web) continue;
      const [a, b, c, d] = web.outline;
      if (a && b && c && d) { const inner = m.web > 0 ? [a, b] : [d, c]; out.push({ form: "polyline", points: inner, closed: false, pen: "thin" }); }
    }
    return out;
  },
}));

const IN = 25.4;
/** Pieces, net length and weight by section. No waste, stock lengths, clips or screws. */
export function cfsDeckTakeoff(read: CfsDeckRead): CfsTakeoffRow[] {
  const rows = new Map<string, CfsTakeoffRow>();
  for (const m of read.members) {
    const p = m.role === "strap" ? null : drawnDeckSection(read.settings, m.designation);
    const strap = (read.settings.floor ?? read.settings.roof)?.bridging;
    const perFt = p?.ok ? cfsGross(p.shape).weightLbPerFt : m.role === "strap" && strap ? strap.widthIn * (strap.mils / 1000 / 0.95) * 12 * STEEL_LB_PER_IN3 : null;
    const was = rows.get(m.designation);
    rows.set(m.designation, { designation: m.designation, pieces: (was?.pieces ?? 0) + 1, lengthMm: (was?.lengthMm ?? 0) + m.lengthMm, weightLb: perFt === null ? null : (was?.weightLb ?? 0) + (perFt * m.lengthMm) / (12 * IN) });
  }
  return [...rows.values()].sort((a, b) => a.designation.localeCompare(b.designation));
}

// ------------------------------------------------------------------ guests

const WITHHELD = "?";
/**
 * What a guest needs to draw the framing, written again from the checked settings: sizes, spacings and the drawn
 * dimensions of a selected product where they differ. No load, strength, bracing claim, source, maker, product or coating.
 */
function guestValues(el: BimElement, elements: Readonly<Record<string, BimElement>>): Record<string, string> {
  const kind = cfsDeckKind(el);
  if (!kind) return {};
  const { settings: s } = readCfsDeckSettings(el);
  const host = s.hostId ? elements[s.hostId] : undefined;
  if (!s.hostId || !host || (kind === "floor" ? host.kind !== "slab" : surfaceFaceRow(host.kind)?.role !== "roof")) return {};
  // The host's id alone frames nothing, and still says this set is there.
  const named = cfsDeckGuestRecord({ ...s, saved: null }, undefined, {});
  if (s.saved) return cfsDeckGuestRecord({ ...s, saved: { signature: "shared", count: 0 } }, undefined, {});
  const l = s.floor ?? s.roof;
  if (!l) return named;
  const supports = l.supports.map((id) => (elements[id]?.kind === "wall" || elements[id]?.kind === "beam" ? id : WITHHELD));
  const openings = Object.fromEntries(Object.entries(l.openings).filter(([k]) => /^(hole|opening)[1-9]\d{0,2}$/.test(k)));
  const codes = [l.header, l.trimmer, ...(s.floor ? [s.floor.joist, s.floor.rim, ...s.floor.girders.flatMap((g) => [g.size, g.post])] : []), ...(s.roof ? [s.roof.rafter, s.roof.hip?.size, s.roof.valley?.size, s.roof.ties?.size, s.roof.ridge?.size, s.roof.ridge?.post] : [])].filter((c) => c !== undefined);
  if (codes.some((c) => !drawnDeckSection(s, c).ok)) return named;
  const shapes: Record<string, CfsEnteredDimensions> = {};
  for (const c of codes) { const own = drawnDeckDimensions(s.products, s.shapes, c); if (Object.keys(own).length) shapes[designationKey(c)] = own; }
  const { coating: _coating, ...rest } = l;
  const joined = s.roof?.joined?.map((id) => (surfaceFaceRow(elements[id]?.kind ?? "")?.role === "roof" ? id : WITHHELD));
  const out = cfsDeckGuestRecord(s, { ...rest, supports, openings, ...(joined ? { joined } : {}), ...(s.roof?.ties ? { ties: { size: s.roof.ties.size } } : {}) }, shapes);
  return Object.keys(out).length ? out : named;
}
export const CFS_DECK_PLAY_VALUES: readonly PlayValuesRow[] = ([["floor", CFS_FLOOR_CLASS], ["roof", CFS_ROOF_CLASS]] as const).map(([kind, classId]) => ({
  id: `structural.cfs_${kind}_framing`, keys: [], forClass: { classId, keys: cfsDeckGuestKeys(kind), read: guestValues },
}));

// ------------------------------------------------------------------ sheet

export const CFS_DECK_SHEET_ID = "struct.cfs_deck_schedule";
const pretty = (role: string) => role.replace(/_/g, " ");
const lb = (v: number) => `${Math.round(v).toLocaleString("en-US")} lb`;

/** The cut list as printed: pieces that read the same share a row, since slopes can differ by less than a pitch prints. */
export function steelCutRows(cuts: readonly CfsDeckCutRow[], units: UnitSystem): string[][] {
  const pitch = (slope: number) => (units === "metric" ? pitchText(slope, units) : `${+(slope * 12).toFixed(2)}/12`);
  const showSkew = cuts.some((c) => c.skewDeg !== undefined);
  const rows = new Map<string, { readonly cells: readonly string[]; count: number }>();
  for (const c of cuts) {
    const cells = [print(c.designation), pretty(c.role), lengthText(c.lengthMm, units), c.slope > 0 ? pitch(c.slope) : "-"];
    // Equal lengths and slopes can still need different plan cuts.
    if (showSkew) cells.push(c.skewDeg ? c.skewDeg.map((d) => d + "°").join(" / ") : "-");
    const key = cells.join("|");
    const row = rows.get(key);
    if (row) row.count += c.count;
    else rows.set(key, { cells, count: c.count });
  }
  return [...rows.values()].map(({ cells, count }) => [...cells, String(count)]);
}

const TRUSS_LOADS: Readonly<Record<(typeof CFS_TRUSS_LOADS)[number], string>> = { topLivePsf: "Top chord live", topSnowPsf: "Top chord snow", topDeadPsf: "Top chord dead", bottomLivePsf: "Bottom chord live", bottomDeadPsf: "Bottom chord dead" };
/** One line a truss mark: how many, how long, and whose drawing it is. */
function trussRows(read: CfsDeckRead, say: (mm: number) => string): string[][] {
  const marks = new Map<string, CfsDeckRead["trusses"][number][]>();
  for (const f of read.trusses) marks.set(f.mark, [...(marks.get(f.mark) ?? []), f]);
  return [
    ...[...marks].map(([mark, [one, ...rest]]) => [`Truss ${print(mark)}`, one ? `${rest.length + 1} of ${say(one.spanMm)} span${one.plies > 1 ? `, ${one.plies} plies` : ""}${one.data.spacingMm ? `, designed at ${say(one.data.spacingMm)}` : ""}. ${one.supplier ? print(one.supplier) : "NO SUPPLIER NAMED"}` : "-"]),
    ["Bears on", read.settings.trusses?.supports.join(", ") || "NOTHING STATED"], ["Trusses", "By their supplier. Not framed or sized here"],
  ];
}

export function cfsDeckSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const units = unitSystemOf(model);
  const read = el ? cfsDeckOf(model.elements, el, units) : null;
  if (!read) return { refused: "Pick a steel floor or roof framing set for this block." };
  const { settings: s } = read;
  const l = s.floor ?? s.roof;
  const d = s.design;
  const say = (mm: number) => lengthText(mm, units);
  const state = !read.complete ? "INCOMPLETE" : read.engineering === "over" ? "OVER STRENGTH" : read.engineering === "complete" ? "every member and item settled" : read.engineering === "none" ? "strength not checked" : "strength not fully checked";
  const accepted = read.choice === "current" ? (read.unresolved.length ? `ACCEPTED WITH ${read.unresolved.length} OPEN: ${read.despite ?? "no reason given"}` : "accepted for these loads") : read.choice === "stale" ? "ACCEPTED FOR OTHER LOADS, GEOMETRY OR EDITIONS" : "not accepted";
  const made = (designation: string) => { const x = selectedProduct(s.products, designation); return x ? `${print(designation)}, ${print(x.maker)}${x.productId ? ` ${print(x.productId)}` : ""} (${print(productEvidence(x))})` : print(designation); };
  const braced = (b: NonNullable<typeof d>["bracing"]) => { const side = (v: number | "held" | undefined) => (v === undefined ? "none" : v === "held" ? "held" : braceSpacing(v, units)); return b ? `top flange ${side(b.topIn)}, bottom ${side(b.bottomIn)}: ${print(b.source)}` : "none counted"; };
  const holds = (name: string, b: NonNullable<typeof d>["bracing"]) => (b?.holds ? [[`${name} hold`, `${lb(b.holds.strengthLb)} each, ${lb(b.holds.connectionLb)} through the connection; ${b.holds.membersPerAnchor} to an anchorage of ${lb(b.holds.anchorLb)}: ${print(b.holds.source)}`]] : []);
  // Members with the same stiffener share a row.
  const stiff = new Map<string, string[]>();
  for (const [key, x] of Object.entries(d?.stiffeners ?? {})) { const what = `${x.designation} x ${say(x.lengthIn * 25.4)}, ${x.fasteners} fasteners to the web${x.fitted ? ", cut to bear on the flange" : ""}: ${print(x.source)}`; stiff.set(what, [...(stiff.get(what) ?? []), key]); }
  const cuts = s.trusses ? [] : cfsDeckCutList(read.members);
  const cutHeaders = ["Section", "Use", "Length", "Slope", ...(cuts.some((c) => c.skewDeg !== undefined) ? ["End skew"] : []), "Pieces"];
  const layoutRows: string[][] = s.trusses ? trussRows(read, say) : !l ? [["-", "NOT STATED"]] : [
    ...(s.floor ? [["Joists", `${made(s.floor.joist)} at ${say(s.floor.spacingMm)}${s.floor.continuous ? ", continuous over dropped supports" : ""}`], ["Rim track", made(s.floor.rim)], ...s.floor.girders.map((g) => [`Girder ${g.id}`, `${g.plies}-${made(g.size)}`])] : []),
    ...(s.roof ? [["Rafters", `${made(s.roof.rafter)} at ${say(s.roof.spacingMm)}`], ...(s.roof.ridge ? [["Ridge", `${s.roof.ridge.plies}-${made(s.roof.ridge.size)}`]] : []), ...(s.roof.hip ? [["Hips", `${s.roof.hip.plies}-${made(s.roof.hip.size)}`]] : []), ...(s.roof.ties ? [["Rafter ties", `${made(s.roof.ties.size)}, at every pair; the ridge carries nothing`]] : []), ...(s.roof.joined ? [["Framed with", s.roof.joined.join(", ")]] : []), ...(s.roof.valley ? [["Valleys", s.roof.valley.kind === "rafters" ? `${s.roof.valley.plies}-${made(s.roof.valley.size)}` : `built over, on ${made(s.roof.valley.size)} laid flat`]] : [])] : []),
    ["Bears on", l.supports.join(", ") || "NOTHING STATED"], ["Acceptance", print(accepted)], ["Coating", l.coating ? print(l.coating) : "NOT STATED"],
    ["Bridging", l.bridging ? `${l.bridging.widthIn} in x ${l.bridging.mils} mil strap, both flanges, ${l.bridging.rowsMm.length} rows` : "none stated"],
    ...(s.floor?.punchouts ? [["Joist punchouts", `${s.floor.punchouts.widthIn} x ${s.floor.punchouts.lengthIn} in at ${s.floor.punchouts.spacingIn} in, first at ${s.floor.punchouts.firstIn} in; none within ${s.floor.punchouts.endClearIn} in of an end or ${s.floor.punchouts.bearingClearIn} in of a bearing`]] : []),
    ["Joist and rafter bracing", braced(d?.bracing)], ["Header, girder, hip and ridge bracing", braced(d?.carrierBracing)],
    ...holds("Joist and rafter braces", d?.bracing), ...holds("Header, girder, hip and ridge braces", d?.carrierBracing), ...[...stiff].map(([what, keys]) => [`Web stiffeners, ${keys.map(print).join(", ")}`, what]),
  ];
  const t = s.trusses;
  const loadRows = t ? [...(t.loads ? [...CFS_TRUSS_LOADS.flatMap((k) => (t.loads?.[k] === undefined ? [] : [[TRUSS_LOADS[k], `${t.loads[k]} psf on plan`]])), ["Source", print(t.loads.source)]] : [["-", "NO LOADS STATED"]]), ["What fastens each bearing", t.seat ? `${t.seat.downLb === undefined ? "down not stated" : `${lb(t.seat.downLb)} down`}, ${t.seat.upliftLb === undefined ? "up not stated" : `${lb(t.seat.upliftLb)} up`}: ${print(t.seat.source)}` : "NOT STATED"]] : !d ? [["-", "NO LOADS STATED"]] : [
    ["Method and combination", `${d.method}, ${print(d.combination)}`], ["Always there", `${d.steadyPsf} psf on plan`], ["On any spans", `${d.patternPsf} psf on plan`], ["Service", d.service ? `${d.service.steadyPsf} + ${d.service.patternPsf} psf, span / ${d.service.spanOver}` : "NOT STATED"],
    ...(read.kind === "roof" ? [["Net uplift", d.uplift ? `${d.uplift.netPsf} psf, ${print(d.uplift.combination)}` : "NOT STATED"]] : []), ...(d.pairTies ? [["Fasteners between pairs", `two rows ${d.pairTies.gaugeIn} in apart at ${d.pairTies.spacingIn} in, ${lb(d.pairTies.tensionLb)} each: ${print(d.pairTies.source)}`]] : []), ["Source", print(d.loadSource)],
  ];
  return {
    template: CFS_DECK_SHEET_ID,
    title: `Steel framing of ${read.kind} ${read.hostId ?? "?"}: ${state}`,
    inputs: [{ key: "pieces", label: t ? "Trusses" : "Pieces", unit: "1", bind: { from: "typed", value: read.members.length + read.trusses.length }, basis: t ? "the placed trusses this set lists" : `worked out from the ${read.kind}, its openings and its supports` }],
    lookups: [], steps: [], checks: [],
    citations: t ? [{ section: "Supplier's design", note: "Loads, reactions and geometry are the supplier's, as entered from the shop drawing. No truss member, joint or deflection is worked out." }, { section: "Not covered", note: "Bracing of the trusses, the deck, bearing walls and footings, and fabrication." }] : [
      { section: "Section sizes", note: "Dimensions follow the designation, with the trade's usual lip and bend radius unless a maker's are entered. Webs are taken without holes, except the joist punchouts stated here." },
      { section: sheetClauses(read.editions, "deck"), note: !read.code.ok ? print(read.code.reason) : `${read.settings.design?.directStrength ? "Direct Strength Method for members" : "Effective Width Method"}. A pair counts as the sum of its two sections.` },
      { section: "Not covered", note: "Connections other than by their stated strength, twist, the deck, bearing walls and footings, and members with holes in their webs." },
    ],
    sections: [
      { title: "Framing", headers: ["Item", "Stated"], rows: layoutRows },
      { title: "Loads", headers: ["Item", "Stated"], rows: loadRows },
      { title: "Checks", headers: ["Members", "Section", "Governs", "Ratio", "Result"], rows: read.rows.length ? read.rows.map((r) => {
        const worst = [...r.checks].sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1))[0];
        return [print(r.target), r.designation, worst?.ratio != null ? print(worst.label) : "-", worst?.ratio != null ? worst.ratio.toFixed(2) : "-", r.status === "ok" ? "OK" : r.status === "over" ? "OVER" : "NOT CHECKED"];
      }) : [["-", "-", "-", "-", "NO LOADS STATED"]] },
      ...(read.supportLoads.length ? [{ title: "Load brought to each support", headers: ["Support", "Most at one place, down", "Most at one place, up", "Places"], rows: read.supportLoads.slice(0, 24).map((x) => [print(x.id), lb(x.mostLb), x.upliftLb > 0.5 ? lb(x.upliftLb) : "-", String(x.places)]) }] : []),
      { title: "Items beyond the members", headers: ["Item", "Where it is settled"], rows: read.items.length ? read.items.map((i) => [print(i.label), i.status === "worked_out" ? `Worked out here: ${print(i.why)}` : i.status === "stated" ? `Stated elsewhere: ${print(i.why)}` : "NOT SETTLED"]) : [["-", "-"]] },
      ...(t ? [] : [{ title: "Cut list", headers: cutHeaders, rows: cuts.length ? steelCutRows(cuts, units) : [["-", "-", "-", "-", "-"]] },
      { title: "Takeoff (net)", headers: ["Section", "Pieces", "Total length", "Weight"], rows: read.members.length ? cfsDeckTakeoff(read).map((r) => [print(r.designation), String(r.pieces), say(r.lengthMm), r.weightLb === null ? "-" : lb(r.weightLb)]) : [["-", "-", "-", "-"]] },
      ...(s.fasteners ? [{ title: "Screws (a count, not a connection check)", headers: ["Use", "Places", "Screw", "Net", "To order"], rows: cfsDeckFasteners(read).map((r) => [print(r.use), String(r.places), r.screw === null ? "NOT STATED" : print(r.screw), r.net === null ? "-" : String(r.net), r.order === null ? "-" : String(r.order)]) }] : [])]),
      { title: "Open items", headers: ["Severity", "Item"], rows: read.findings.length ? [...read.findings.slice(0, 24).map((f) => [f.severity, print(f.message)]), ...(read.findings.length > 24 ? [["-", `AND ${read.findings.length - 24} MORE`]] : [])] : [["-", "none"]] },
    ],
    result: { key: "pieces", label: t ? "Trusses listed (a schedule, not a finding of compliance)" : "Pieces of steel framing (a schedule, not a finding of compliance)" },
  };
}

export const CFS_DECK_SHEET: CalcSheetTemplateRow = { id: CFS_DECK_SHEET_ID, label: "Steel floor or roof framing schedule and checks", discipline: "structure", subjectKinds: ["component"], build: (model, request) => cfsDeckSheet(model, request) };
/** What a floor or roof set's own answer can change with. */
export const CFS_DECK_READS: readonly BimElement["kind"][] = ["slab", "footprint_roof", "wall", "beam", "opening", "component", "determination"] as BimElement["kind"][];
const listsTruss = (elements: Readonly<Record<string, BimElement>>, set: BimElement | undefined, candidate: BimElement): boolean => {
  const parts = set ? readCfsDeckSettings(set).settings.trusses?.parts : undefined;
  return parts !== undefined && (candidate.kind === "part_type" ? parts.some((id) => { const p = elements[id]; return p?.kind === "part" && p.typeId === candidate.id; }) : parts.includes(candidate.id));
};
export const CFS_DECK_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CFS_DECK_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isCfsDeck(el)) return false;
    out.add(el.id);
    for (const dep of cfsDeckOf(elements, el)?.dependsOn ?? []) { const other = elements[dep]; if (other) out.add(other.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isCfsDeck(elements[id]) && (candidate.kind === "part" || candidate.kind === "part_type"
    ? listsTruss(elements, elements[id], candidate) : CFS_DECK_READS.includes(candidate.kind) || surfaceFaceRow(candidate.kind)?.role === "roof"),
};
