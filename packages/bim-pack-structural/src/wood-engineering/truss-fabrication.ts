// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, convexIntersectionArea, sha384Digest } from "@permitzip/bim-kernel";
import { csvField } from "@permitzip/bim-kernel/csv-field";
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { WordSystem } from "../calc-words";
import { sectionOf } from "../wood-member/member-material";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { WOOD_TRUSS_ANALYSIS_EXAMPLE, woodTrussAnalysis, woodTrussAnalysisInputSchema, type WoodTrussAnalysisResult } from "./truss-analysis";
import { runToNds, stated, words, type Worked } from "./worked";

export const WOOD_TRUSS_FABRICATION_CALC_ID = "struct.wood_truss_fabrication";

// All angles are in the member's local plane. A positive cut angle moves
// the cut line towards the member's end as one moves to its left.
const id = z.string().trim().min(1).max(40);
const length = z.number().finite().min(-24).max(24);
const angle = z.number().finite().min(-80).max(80);
const size = z.number().finite().positive().max(120);
const utilisation = z.number().finite().min(0).max(100);
const evidence = z.strictObject({ joint: id, utilisation, source: words("the external calculation and revision") });

/**
 * The cuts and plates come from the truss designer or manufacturer. Inset is
 * measured along the member from its end joint towards the member. Plate
 * centres are offsets in the truss's global x/y axes from the named joint.
 * The external verification must cover this exact analysis and layout.
 */
export const woodTrussFabricationInputSchema = z.strictObject({
  nds: ndsBasisSchema,
  analysis: z.unknown(),
  pieces: z.array(z.strictObject({
    member: id, start_inset_in: length, end_inset_in: length,
    start_angle_deg: angle, end_angle_deg: angle,
  })).max(120).default([]),
  plates: z.array(z.strictObject({
    joint: id, face: z.enum(["near", "far"]), product: words("the plate product and gauge"),
    source: words("the plate layout drawing"), width_in: size, height_in: size,
    dx_in: z.number().finite().min(-120).max(120), dy_in: z.number().finite().min(-120).max(120), angle_deg: z.number().finite().min(-180).max(180),
  })).max(160).default([]),
  /** The longest stick the shop can get. A cut from a longer one has to be spliced, and a splice is the designer's. */
  stock: z.strictObject({ longest_in: z.number().finite().positive().max(1_200), source: words("where the longest stock length comes from") }).optional(),
  verification: z.strictObject({
    basis_digest: z.string().regex(/^sha384:[0-9a-f]{96}$/),
    source: words("the external truss design and revision"),
    joints: z.array(evidence).max(80), bearings: z.array(evidence).max(8),
    deflection: z.strictObject({ utilisation, source: words("the deflection calculation") }),
    bracing_source: words("the permanent bracing design"),
    handling_source: words("the handling and erection instructions"),
  }).optional(),
});
export type WoodTrussFabricationInput = z.input<typeof woodTrussFabricationInputSchema>;

export interface TrussCutRow {
  readonly member: string; readonly size: string; readonly from: string; readonly to: string;
  readonly depthIn: number; readonly centreLengthIn: number; readonly stockLengthIn: number;
  readonly startInsetIn: number; readonly endInsetIn: number; readonly startAngleDeg: number; readonly endAngleDeg: number;
}
/** Bracing the lumber check counts on, in one length of a member between two joints. It is put on where the truss stands, not in the shop. */
export interface TrussBraceRow {
  readonly member: string; readonly from: string; readonly to: string; readonly rows: number;
  /** The unbraced length the check used: no two rows, and no row and joint, may be further apart. */
  readonly atMostIn: number;
  /** Equal spaces, inches along the centre line from the member's first joint. */
  readonly atIn: readonly number[];
  readonly compressionLb: number;
  /** On each row; null where the analysis states no share of the compression. */
  readonly forceLb: number | null;
}
export interface WoodTrussFabricationResult {
  readonly basisDigest: string; readonly cuts: readonly TrussCutRow[]; readonly bracing: readonly TrussBraceRow[];
  readonly plates: z.output<typeof woodTrussFabricationInputSchema>["plates"];
  /** Joint coordinates from the same parsed design as the checked stock and plate schedules. */
  readonly layout: Pick<z.output<typeof woodTrussAnalysisInputSchema>, "mark" | "joints">;
  readonly analysis: WoodTrussAnalysisResult;
}

const round = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;
const digestOf = (value: unknown): string => sha384Digest(canonicalBytes(value));
interface Point { readonly x: number; readonly y: number }

/** The same cut outline is used for the drawing and the plate contact check. */
function cutOutline(c: TrussCutRow, from: Point, to: Point): readonly Point[] {
  const l = Math.hypot(to.x - from.x, to.y - from.y);
  const ux = (to.x - from.x) / l, uy = (to.y - from.y) / l;
  const point = (y: number, end: boolean): Point => {
    const s = end ? l - c.endInsetIn + y * Math.tan(c.endAngleDeg * Math.PI / 180) : c.startInsetIn + y * Math.tan(c.startAngleDeg * Math.PI / 180);
    return { x: from.x + ux * s - uy * y, y: from.y + uy * s + ux * y };
  };
  const h = c.depthIn / 2;
  return [point(-h, false), point(-h, true), point(h, true), point(h, false)];
}

/** Gross overlap of the cut member and the plate outline. This does not
 * establish net tooth area, edge distances or a plate's resistance. */
function plateOutline(centre: Point, width: number, height: number, angle: number): Point[] {
  const a = angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
  return corners.map(([x, y]) => ({
    x: centre.x + x * width / 2 * c - y * height / 2 * s,
    y: centre.y + x * width / 2 * s + y * height / 2 * c,
  }));
}

/**
 * Straight, single-ply sawn members only. The cut line at transverse offset
 * y is startInset + y*tan(startAngle) at one end and
 * L - endInset + y*tan(endAngle) at the other. The stock length encloses all
 * four corners, including opposite-handed cuts. It is not a saw program.
 */
export function trussCutGeometry(
  member: string, sizeLabel: string, from: string, to: string, span: number, depth: number,
  cut: { readonly start_inset_in: number; readonly end_inset_in: number; readonly start_angle_deg: number; readonly end_angle_deg: number },
): TrussCutRow | string {
  const a = Math.tan(cut.start_angle_deg * Math.PI / 180);
  const b = Math.tan(cut.end_angle_deg * Math.PI / 180);
  const centre = span - cut.start_inset_in - cut.end_inset_in;
  if (!(span > 0 && depth > 0 && [span, depth, centre, a, b].every(Number.isFinite)) || centre - depth / 2 * Math.abs(b - a) <= 0) {
    return `${member}: the end cuts cross or the member has no length.`;
  }
  return {
    member, size: sizeLabel, from, to, depthIn: depth, centreLengthIn: round(centre),
    stockLengthIn: round(centre + depth / 2 * (Math.abs(a) + Math.abs(b))),
    startInsetIn: cut.start_inset_in, endInsetIn: cut.end_inset_in,
    startAngleDeg: cut.start_angle_deg, endAngleDeg: cut.end_angle_deg,
  };
}

function fabrication(i: z.output<typeof woodTrussFabricationInputSchema>): Worked<WoodTrussFabricationResult> | string {
  if (!i.analysis || typeof i.analysis !== "object" || Array.isArray(i.analysis)) return "State the truss analysis inputs.";
  if (Object.hasOwn(i.analysis, "nds")) return "Leave nds out of analysis: the project supplies the Code of Record.";
  const parsed = woodTrussAnalysisInputSchema.safeParse({ ...i.analysis, nds: i.nds });
  if (!parsed.success) return `Truss analysis: ${parsed.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`;
  const a = parsed.data;
  const analysis = woodTrussAnalysis(a);
  if (typeof analysis === "string") return analysis;
  const open = [...analysis.open];
  const checks = [...analysis.checks];
  const joints = new Map(a.joints.map((j) => [j.id, j]));
  const members = new Map(a.members.map((m) => [m.id, m]));
  const cuts: TrussCutRow[] = [];
  const seen = new Set<string>();
  for (const p of i.pieces) {
    const m = members.get(p.member);
    if (seen.has(p.member)) { open.push(`Duplicate cut for ${p.member}.`); continue; }
    seen.add(p.member);
    if (!m) { open.push(`${p.member} is not in this truss.`); continue; }
    const lumber = a.lumber[m.lumber];
    if (!lumber || lumber.values.family !== "sawn_lumber" || lumber.plies !== 1) {
      open.push(`${m.id}: only single-ply sawn members have cut geometry here.`); continue;
    }
    const section = sectionOf(lumber.values, lumber);
    const from = joints.get(m.joints[0] ?? "");
    const to = joints.get(m.joints[m.joints.length - 1] ?? "");
    if (typeof section === "string" || !from || !to) { open.push(`${m.id}: its section or end joints cannot be read.`); continue; }
    const dx = to.x_in - from.x_in, dy = to.y_in - from.y_in, span = Math.hypot(dx, dy);
    if (span < 1e-6 || m.joints.some((j, k) => {
      const at = joints.get(j);
      if (!at) return true;
      const x = at.x_in - from.x_in, y = at.y_in - from.y_in;
      const station = (x * dx + y * dy) / span;
      const prev = k ? joints.get(m.joints[k - 1] ?? "") : undefined;
      return Math.abs(x * dy - y * dx) / span > 0.01 || station < -0.01 ||
        (prev ? station <= ((prev.x_in - from.x_in) * dx + (prev.y_in - from.y_in) * dy) / span + 1e-6 : false);
    })) { open.push(`${m.id}: bent or repeated joints need separate pieces and an engineered splice.`); continue; }
    const row = trussCutGeometry(m.id, section.label, from.id, to.id, span, section.depthIn, p);
    if (typeof row === "string") open.push(row); else cuts.push(row);
  }
  for (const m of a.members) if (!seen.has(m.id)) open.push(`No cut layout for ${m.id}.`);
  const faces = { near: new Map<string, readonly Point[]>(), far: new Map<string, readonly Point[]>() };
  // All pieces occupy one plane. Touching edges are valid. A common area
  // means the two members cannot be assembled as drawn, even with plates.
  const outlines = new Map<string, readonly Point[]>();
  for (const cut of cuts) {
    const from = joints.get(cut.from), to = joints.get(cut.to);
    if (!from || !to) continue;
    const polygon = cutOutline(cut, { x: from.x_in, y: from.y_in }, { x: to.x_in, y: to.y_in });
    for (const [id, other] of outlines) {
      if (convexIntersectionArea(other, polygon) > 1e-6) open.push(`Cut members ${id} and ${cut.member} overlap in the truss plane.`);
    }
    outlines.set(cut.member, polygon);
  }
  for (const p of i.plates) {
    const key = `${p.joint}/${p.face}`;
    if (!joints.has(p.joint)) open.push(`Plate at unknown joint ${p.joint}.`);
    if (faces[p.face].has(p.joint)) open.push(`Duplicate plate on ${key}.`);
    const rad = p.angle_deg * Math.PI / 180;
    const x = -p.dx_in * Math.cos(rad) - p.dy_in * Math.sin(rad);
    const y = p.dx_in * Math.sin(rad) - p.dy_in * Math.cos(rad);
    if (Math.abs(x) > p.width_in / 2 + 1e-6 || Math.abs(y) > p.height_in / 2 + 1e-6) open.push(`${key}: the plate does not cover its joint.`);
    const joint = joints.get(p.joint);
    if (!joint) continue;
    const plate = plateOutline({ x: joint.x_in + p.dx_in, y: joint.y_in + p.dy_in }, p.width_in, p.height_in, p.angle_deg);
    // Opposite faces may coincide in plan. Two plates on one face cannot.
    for (const [otherJoint, outline] of faces[p.face]) {
      if (convexIntersectionArea(outline, plate) > 1e-6)
        open.push(`Plates ${otherJoint}/${p.face} and ${key} overlap on the same face.`);
    }
    faces[p.face].set(p.joint, plate);
    for (const m of a.members.filter((member) => member.joints.includes(p.joint))) {
      const outline = outlines.get(m.id);
      if (!outline) continue;
      const overlap = convexIntersectionArea(outline, plate);
      if (overlap <= 1e-6) open.push(`${key}: the plate has no gross overlap with cut member ${m.id}.`);
    }
  }
  for (const j of a.joints) for (const face of ["near", "far"] as const) {
    if (!faces[face].has(j.id)) open.push(`No ${face} plate at ${j.id}; this workflow requires a plate on both faces.`);
  }
  if (i.stock) for (const c of cuts) if (c.stockLengthIn > i.stock.longest_in + 1e-6)
    open.push(`${c.member} needs a ${c.stockLengthIn} in. stick, and the longest there is ${i.stock.longest_in} in. (${i.stock.source}). It needs a splice from the truss designer, as separate pieces.`);
  const restraints = analysis.detail?.restraints ?? [];
  // Limit generated stations across the drawing and CSV before expanding any arrays.
  // This is an output budget only. The analysis can still report the full row count.
  if (restraints.reduce((sum, r) => sum + r.rows, 0) > 10_000)
    return "More than 10,000 bracing locations on one truss. Check the unbraced lengths and their units.";
  const bracing = restraints.flatMap((r) => r.panels.map((p): TrussBraceRow => ({
    member: r.member, from: p.from, to: p.to, rows: p.rows, atMostIn: r.unbracedIn,
    atIn: Array.from({ length: p.rows }, (_, n) => p.startIn + p.lengthIn * (n + 1) / (p.rows + 1)),
    compressionLb: r.compressionLb, forceLb: r.forceLb,
  })));
  let basisDigest: string;
  // The stock length is in the digest only where it is stated, so a record made before it could be still matches.
  try { basisDigest = digestOf({ analysis: a, pieces: i.pieces, plates: i.plates, ...(i.stock ? { stock: i.stock } : {}) }); }
  catch { return "The analysis or layout contains text that cannot be included in the input digest."; }
  const v = i.verification;
  if (!v) open.push("External joint, bearing, deflection, bracing and handling records are not supplied.");
  else if (v.basis_digest !== basisDigest) open.push("The external verification does not match the current analysis and fabrication layout.");
  else {
    const compare = (name: string, value: number, source: string) => checks.push({
      key: name, label: name, utilisation: value, cite: [stated("External design record", source)],
      words: `Externally stated demand / limit: ${value}`,
    });
    const checkRows = (rows: readonly z.output<typeof evidence>[], required: ReadonlySet<string>, label: string) => {
      const found = new Set<string>();
      for (const r of rows) {
        if (!required.has(r.joint) || found.has(r.joint)) { open.push(`${label}: unknown or duplicate joint ${r.joint}.`); continue; }
        found.add(r.joint); compare(`${label} ${r.joint}`, r.utilisation, r.source);
      }
      for (const j of required) if (!found.has(j)) open.push(`No external ${label.toLowerCase()} check for ${j}.`);
    };
    checkRows(v.joints, new Set(a.joints.map((j) => j.id)), "Joint");
    checkRows(v.bearings, new Set(a.supports.map((s) => s.joint)), "Bearing");
    compare("Deflection", v.deflection.utilisation, v.deflection.source);
  }
  return {
    name: a.mark ?? "Truss", checks, open, ...(analysis.barred ? { barred: analysis.barred } : {}), notes: [
      "Plate, bearing and deflection utilizations are supplied by the external designer; this tool does not design metal connector plates or verify the source documents.",
      ...(v && v.basis_digest === basisDigest ? [`External design: ${v.source}. Bracing: ${v.bracing_source}. Handling: ${v.handling_source}.`] : []),
      ...(analysis.notes ?? []),
    ],
    values: [{ key: "fabrication_basis", label: "Fabrication input digest", value: basisDigest, unit: null, cite: [stated("Input digest", "not a signature or proof of approval")] }],
    steps: cuts.map((c) => ({ label: `Cut ${c.member}`, detail: `${c.size}, ${c.stockLengthIn} in stock, cuts at ${c.startAngleDeg}° and ${c.endAngleDeg}°`, cite: [stated("Cut layout", "straight member geometry and stated end cuts")] })),
    detail: { basisDigest, cuts, bracing, plates: i.plates, layout: { mark: a.mark, joints: a.joints }, analysis: analysis.detail },
  };
}

export const runWoodTrussFabrication = (raw: unknown, units: WordSystem = "imperial"): CalcOutput<WoodTrussFabricationResult | null> =>
  runToNds(woodTrussFabricationInputSchema, raw, WOOD_TRUSS_FABRICATION_CALC_ID,
    "Fabrication handoff from stated cuts and external design records. This does not design metal plates or authorize production.",
    "Plate tooth capacity and placement, bearing, deflection, bracing and erection require the external design record.",
    fabrication, units);

// Synthetic inputs for demonstrating the handoff. No plate or cut in this
// example is a manufacturing specification.
const { nds: exampleNds, ...exampleAnalysis } = WOOD_TRUSS_ANALYSIS_EXAMPLE;
const sampleAnalysis = {
  ...exampleAnalysis,
  plates: exampleAnalysis.members.flatMap((m) => m.joints.map((joint) => ({
    joint, member: m.id, capacity_lb: 3000, source: "SAMPLE plate values",
  }))),
};
// Worked 6:12 truss. The heels sit on the bottom chord, the ridge is
// plumb, and the webs end against or just clear of the chord faces.
const degrees = (slope: number) => Math.atan(slope) * 180 / Math.PI;
const cut = (member: string, start: number, end: number, a: number, b: number) => ({
  member, start_inset_in: start, end_inset_in: end, start_angle_deg: degrees(a), end_angle_deg: degrees(b),
});
const halfChord = 5.5 / 2, heel = halfChord * Math.sqrt(5);
const samplePieces = [
  cut("TC1", heel, 0, -2, 0.5), cut("TC2", 0, heel, -0.5, 2), cut("BC", 0, 0, 0, 0),
  cut("W1", halfChord / 0.8, 3 * Math.sqrt(5), 0.75, 2),
  cut("W2", halfChord, heel / 2 + 1.75 / 2, 0, 0),
  cut("W3", 3 * Math.sqrt(5), halfChord / 0.8, -2, -0.75),
];
const samplePlates = exampleAnalysis.joints.flatMap((j) => (["near", "far"] as const).map((face) => ({
  joint: j.id, face, product: "SAMPLE plate", source: "SAMPLE layout", width_in: 16, height_in: 12, dx_in: 0, dy_in: 0, angle_deg: 0,
})));
const sampleBasis = digestOf({ analysis: woodTrussAnalysisInputSchema.parse({ ...sampleAnalysis, nds: exampleNds }), pieces: samplePieces, plates: samplePlates });
export const WOOD_TRUSS_FABRICATION_EXAMPLE = {
  nds: exampleNds, analysis: sampleAnalysis, pieces: samplePieces, plates: samplePlates,
  verification: {
    basis_digest: sampleBasis, source: "SAMPLE external design",
    joints: exampleAnalysis.joints.map((j) => ({ joint: j.id, utilisation: 0.5, source: "SAMPLE joint check" })),
    bearings: exampleAnalysis.supports.map((s) => ({ joint: s.joint, utilisation: 0.5, source: "SAMPLE bearing check" })),
    deflection: { utilisation: 0.5, source: "SAMPLE deflection check" }, bracing_source: "SAMPLE bracing plan", handling_source: "SAMPLE erection plan",
  },
} satisfies WoodTrussFabricationInput;
export const WOOD_TRUSS_FABRICATION_CALC = defineCalc({
  id: WOOD_TRUSS_FABRICATION_CALC_ID, version: "1.1.0", domain: "struct",
  title: "Wood truss fabrication handoff",
  summary: "Checks straight single-ply cut geometry and prepares cut and plate schedules using a matching externally supplied design record. It does not design metal plates or authorize production.",
  codeFamily: null, needsModel: false, input: woodTrussFabricationInputSchema, example: WOOD_TRUSS_FABRICATION_EXAMPLE,
  run: (input) => runWoodTrussFabrication(input),
});

// Preserve negative-looking string identifiers as text, while numeric cut dimensions stay numeric.
const cell = (v: string | number): string => csvField(typeof v === "string" && v.trimStart().startsWith("-") ? "'" + v : String(v), typeof v === "string");
const csv = (rows: readonly (readonly (string | number)[])[]): string => rows.map((r) => r.map(cell).join(",")).join("\n");

const xml = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
/** A dimensioned planar layout in inches. The cut lines follow the same local
 * axes as the stock calculation. Plate outlines are their stated positions. */
function drawingOf(result: WoodTrussFabricationResult): string {
  const joints = new Map(result.layout.joints.map((j) => [j.id, { x: j.x_in, y: j.y_in }]));
  const shapes: { readonly points: readonly Point[]; readonly label: string; readonly plate: boolean; readonly far?: boolean }[] = [];
  for (const c of result.cuts) {
    const from = joints.get(c.from), to = joints.get(c.to);
    if (!from || !to) continue;
    shapes.push({ points: cutOutline(c, from, to), label: c.member, plate: false });
  }
  for (const p of result.plates) {
    const j = joints.get(p.joint);
    if (!j) continue;
    const points = plateOutline({ x: j.x + p.dx_in, y: j.y + p.dy_in }, p.width_in, p.height_in, p.angle_deg);
    shapes.push({ points, label: `${p.joint} ${p.face}`, plate: true, far: p.face === "far" });
  }
  const points = shapes.flatMap((s) => s.points);
  const minX = Math.min(...points.map((p) => p.x)), maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y)), maxY = Math.max(...points.map((p) => p.y));
  const font = Math.max(maxX - minX, maxY - minY) / 85;
  const pad = font * 3, width = maxX - minX + 2 * pad, height = maxY - minY + 2 * pad + font * 3;
  const polygons = shapes.map((s) => `<polygon points="${s.points.map((p) => `${p.x},${p.y}`).join(" ")}" fill="${s.plate ? "none" : "#f4dfb6"}" stroke="${s.plate ? "#28618c" : "#423b30"}" stroke-width="${font / 12}"${s.far ? ' stroke-dasharray="' + font / 2 + ' ' + font / 3 + '"' : ""}/>`).join("");
  const labels = shapes.filter((s) => !s.plate).map((s) => {
    // A fifth of the way along: joints and bracing are usually at halves, thirds and quarters.
    const [a, b, c, d] = s.points as [Point, Point, Point, Point];
    const x = (0.8 * (a.x + d.x) + 0.2 * (b.x + c.x)) / 2, y = (0.8 * (a.y + d.y) + 0.2 * (b.y + c.y)) / 2 - font / 3;
    return `<text x="${x}" y="${-y}" font-size="${font}" text-anchor="middle">${xml(s.label)}</text>`;
  }).join("");
  const text = (at: Point, words: string, more = "") => `<text x="${at.x}" y="${-at.y}" font-size="${font}"${more}>${xml(words)}</text>`;
  // Beside its joint, not on the members' marks.
  const names = result.layout.joints.map((j) => text({ x: j.x_in + font * 0.6, y: j.y_in + font * 0.6 }, j.id, ` font-weight="bold" paint-order="stroke" stroke="#fff" stroke-width="${font / 3}"`)).join("");
  const braces = result.bracing.flatMap((b) => {
    const c = result.cuts.find((x) => x.member === b.member), from = c && joints.get(c.from), to = c && joints.get(c.to);
    if (!c || !from || !to) return [];
    const l = Math.hypot(to.x - from.x, to.y - from.y), h = c.depthIn / 2;
    return b.atIn.map((s) => {
      const x = from.x + (to.x - from.x) * s / l, y = -(from.y + (to.y - from.y) * s / l);
      return `<path d="M ${x - h} ${y - h} L ${x + h} ${y + h} M ${x - h} ${y + h} L ${x + h} ${y - h}" fill="none" stroke="#a3341f" stroke-width="${font / 5}"/>`;
    });
  });
  const dimY = -minY + font * 1.3;
  const dimension = `<path d="M ${minX} ${dimY - font / 3} v ${font * 2 / 3} m 0 ${-font / 3} H ${maxX} m 0 ${-font / 3} v ${font * 2 / 3}" fill="none" stroke="#172b3a" stroke-width="${font / 12}"/><text x="${(minX + maxX) / 2}" y="${dimY + font}" font-size="${font}" text-anchor="middle">Layout width ${round(maxX - minX)} in</text>`;
  const under = [
    `Truss ${result.layout.mark ?? "layout"}, revision ${result.analysis.revision}. Input digest ${result.basisDigest.slice(7, 23)}`,
    ...(braces.length ? ["X: row of bracing the lumber check counts on, put on where the truss stands. See the bracing schedule"] : []),
  ].map((line, k) => text({ x: minX, y: -(dimY + font * (2.6 + 1.4 * k)) }, line)).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX - pad} ${-maxY - pad} ${width} ${height}" role="img"><title>Truss ${xml(result.layout.mark ?? "layout")} — stated cuts and plates, inches</title><g transform="scale(1,-1)">${polygons}</g><g fill="#172b3a" font-family="sans-serif">${labels}${names}${dimension}${under}</g>${braces.join("")}</svg>`;
}

/** Export schedules and a planar layout only when the current checks pass. */
export function woodTrussFabricationCsv(raw: unknown, units: WordSystem = "imperial"): { readonly cuts: string; readonly plates: string; readonly bracing: string; readonly drawingSvg: string } | { readonly refused: string } {
  const out = runWoodTrussFabrication(raw, units);
  if (!out.detail || out.values.find((v) => v.key === "status")?.value !== "passes") {
    return { refused: "Complete the truss analysis, cut layout and matching external verification before exporting." };
  }
  return {
    cuts: csv([["Member", "Size", "From", "To", "Depth (in)", "Centre length (in)", "Stock length (in)", "Start inset (in)", "End inset (in)", "Start angle (deg)", "End angle (deg)"],
      ...out.detail.cuts.map((c) => [c.member, c.size, c.from, c.to, c.depthIn, c.centreLengthIn, c.stockLengthIn, c.startInsetIn, c.endInsetIn, c.startAngleDeg, c.endAngleDeg])]),
    plates: csv([["Joint", "Face", "Product", "Source", "Width (in)", "Height (in)", "X offset (in)", "Y offset (in)", "Angle (deg)"],
      ...out.detail.plates.map((p) => [p.joint, p.face, p.product, p.source, p.width_in, p.height_in, p.dx_in, p.dy_in, p.angle_deg])]),
    bracing: csv([["Member", "From", "To", "Rows", "No further apart than (in)", "At, from the member's first joint (in)", "Compression in the member (lb)", "Force on each row (lb)"],
      ...out.detail.bracing.map((b) => [b.member, b.from, b.to, b.rows, b.atMostIn, b.atIn.join("; "), Math.round(b.compressionLb), b.forceLb === null ? "not stated" : Math.round(b.forceLb)])]),
    drawingSvg: drawingOf(out.detail),
  };
}
