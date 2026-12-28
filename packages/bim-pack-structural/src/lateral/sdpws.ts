// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Wood structural panel shear walls and diaphragms by the 2021 Special Design
 * Provisions for Wind and Seismic (ANSI/AWC SDPWS-2021): the pure part.
 *
 * What is computed here and what is not:
 *
 * - The nominal unit shear capacity (vn) and the apparent shear stiffness (Ga)
 *   are the engineer's, read from SDPWS Tables 4.3A, 4.2A or 4.2C for the
 *   assembly they state, each with its source. The tables are AWC's; they are
 *   not reproduced here, so nothing here can fill one in.
 * - The adjustments the standard makes to them are computed: the ASD and LRFD
 *   factors, the specific gravity adjustment, the unblocked factor, the aspect
 *   ratio factors and the 10d nail and inside hold-down factor.
 * - The aspect ratio limits and the construction conditions the standard puts
 *   on the assembly are checked against what is stated.
 * - The three-term deflection equations are worked out where every input they
 *   need is stated. A missing one is named, never taken as zero.
 *
 * Every rule names its section. Units are the standard's own: pounds, feet,
 * inches, plf, psi, kips/in.
 *
 * Perforated walls and force transfer around openings are in
 * `shear-wall-methods.ts`; cantilevered diaphragms, torsional irregularity,
 * story strength and story drift are here and in `lateral-stories.ts`.
 *
 * A wall sheathed on both faces takes §4.3.5.4: wood structural panels on
 * both, or on one with gypsum wallboard on the other. Each face's vn and Ga
 * are stated; how they add up is worked out here.
 *
 * A wall of gypsum board alone (§4.3.7.5) and a high-load blocked diaphragm
 * (§4.2.8.1.2, Table 4.2B) are the same: the values are stated, the limits and
 * conditions are checked.
 *
 * Not covered, and refused or left out: other sheathing materials, two faces
 * that are both unblocked, panels over gypsum.
 */

export const SDPWS_RULE = "struct.sdpws_wood_structural_panels";
export const SDPWS_RULES = [{ family: "sdpws", edition: "2021", rule: SDPWS_RULE }] as const;

const source = z.string().trim().min(3).max(160);
const positive = (max: number) => z.number().finite().positive().max(max);

const nail = z.strictObject({
  /** As the table names it: "8d common", "10d common", "6d common". */
  size: z.string().trim().regex(/^(6|8|10)d (common|galvanized box|box)$/, "is a nail the wood structural panel tables name, such as \"8d common\""),
  edgeIn: positive(12),
  fieldIn: positive(24),
});
/** Any fastener: a gypsum board wall's are named by Table 4.3C, not by the panel tables. */
const fastener = z.strictObject({ size: z.string().trim().min(2).max(80), edgeIn: positive(12), fieldIn: positive(24) });
const chord = z.strictObject({ areaIn2: positive(500), ePsi: positive(5_000_000), source });
/** Specific gravity of the framing, NDS Table 12.3.3A. */
const g = z.strictObject({ value: z.number().finite().min(0.3).max(0.8), source });

const plf = z.strictObject({ plf: positive(5000), source });
const stiffness = z.strictObject({ kipsPerIn: positive(500), source });
/** The sheathing on the wall's other face, with its own values from Table 4.3A or 4.3C. */
const otherFace = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("wood_structural_panel"), panel: z.string().trim().min(2).max(60), thicknessIn: positive(1.5), nail, blocked: z.boolean(), nominal: plf, ga: stiffness.optional(),
    /** Its panel joints fall on other studs than the first face's (Table 4.3A footnote 6). */
    jointsOffset: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal("gypsum_wallboard"), panel: z.string().trim().min(2).max(60), blocked: z.boolean(), nominal: plf, ga: stiffness.optional() }),
]);

export const sdpwsWallSchema = z.strictObject({
  panel: z.string().trim().min(2).max(60),
  thicknessIn: positive(1.5),
  nail: fastener,
  blocked: z.boolean(),
  /**
   * The wall is sheathed with gypsum board and nothing else counts (§4.3.7.5): vn and Ga are then Table 4.3C's row for
   * this board, blocking, stud spacing and fastener, with nothing more to multiply them by.
   */
  gypsum: z.strictObject({
    /** Courses laid across the studs have their end joints staggered. */
    endJointsStaggered: z.boolean(),
    /** From the fasteners to the board's edges and ends. */
    edgeDistanceIn: positive(3),
  }).optional(),
  studSpacingIn: positive(48),
  /** Nominal width of the framing at adjoining panel edges, inches: 2, 3, or two 2x (stated as 4). */
  edgeFramingIn: z.number().finite().min(1).max(8),
  g,
  /**
   * Nominal unit shear capacity vn from Table 4.3A. Where the wall is unblocked, Eq. 4.3-2 starts from the blocked
   * wall's vn for studs at 24 in and nails at 6 in along panel edges, whatever its own studs are.
   */
  nominal: plf,
  /** Which face of the end post the hold-down is on. Table 4.3A footnote 10 needs it for 10d common nails. */
  holdDownFace: z.enum(["inside", "outside", "centered"]).optional(),
  /** Apparent shear stiffness Ga, with any footnote adjustment already in it. */
  ga: stiffness.optional(),
  otherFace: otherFace.optional(),
  chord: chord.optional(),
  /** Eq. 4.3-1's Δa: the overturning anchorage's vertical deformation (slip, elongation, shrinkage) plus the compression deformation at the other end, at the induced unit shear. */
  anchorSlip: z.strictObject({
    in: z.number().finite().nonnegative().max(4),
    /** The uplift that slip is for. Stated, the slip is taken in proportion to the force; force transfer walls need it, since each pier has its own. */
    atLb: positive(1_000_000).optional(),
    source,
  }).optional(),
}).superRefine((w, ctx) => {
  if (!w.gypsum && !nail.shape.size.safeParse(w.nail.size).success) ctx.addIssue({ code: "custom", path: ["nail", "size"], message: "is a nail the wood structural panel tables name, such as \"8d common\"" });
  if (w.gypsum && w.otherFace?.kind === "wood_structural_panel") ctx.addIssue({ code: "custom", path: ["otherFace"], message: "state the wood structural panels as the first face and the gypsum as the other" });
});
export type SdpwsWall = z.infer<typeof sdpwsWallSchema>;

const directional = z.strictObject({
  plf: positive(5000),
  ga: positive(500).optional(),
  source,
  /** The table row's "minimum nominal width of nailed face" the vn was read for, inches: 2 or 3. */
  faceIn: z.union([z.literal(2), z.literal(3)]).optional(),
});
export const sdpwsDiaphragmSchema = z.strictObject({
  panel: z.string().trim().min(2).max(60),
  thicknessIn: positive(1.5),
  nail,
  blocked: z.boolean(),
  /** A high-load diaphragm (§4.2.8.1.2): vn and Ga are Table 4.2B's for these lines of nails. */
  highLoad: z.strictObject({
    nailLines: z.union([z.literal(2), z.literal(3)]),
    /** Lines equally spaced, and nails staggered in each line where they are 3 in or closer. */
    linesEvenAndStaggered: z.boolean(),
    edgeDistanceIn: positive(3),
    /** Nominal depth of the framing and blocking the nails go into, and the nominal width of their nailed face at boundaries and at adjoining panel edges. */
    framingDepthIn: positive(24),
    boundaryFramingIn: positive(12),
    /** No panel under 4 x 8 ft but at boundaries and changes in framing. */
    fullPanels: z.boolean(),
  }).optional(),
  framingSpacingIn: positive(48),
  /** Nominal width of the framing and blocking at adjoining panel edges, inches. Close edge nailing needs 3 (4.2.8.1.1(3)). */
  edgeFramingIn: z.number().finite().min(1).max(8).optional(),
  /**
   * The same at the continuous adjoining panel edges (Figure 4B) where it is wider than at the staggered ones, which
   * edgeFramingIn then gives. 0 says that the layout has no continuous adjoining edge.
   */
  continuousEdgeFramingIn: z.number().finite().min(0).max(8).optional(),
  g,
  /** vn (and Ga) for load in each direction: the layout case depends on the direction (Tables 4.2A and 4.2C, footnote 6). */
  nominal: z.strictObject({ x: directional.optional(), y: directional.optional() }),
  chord: chord.optional(),
  /** Chord splices along the span: distance to the nearest support, and slip at the induced unit shear. An empty list says there are none. */
  splices: z.array(z.strictObject({ xFt: z.number().finite().nonnegative().max(500), slipIn: z.number().finite().nonnegative().max(2) })).max(12).optional(),
  maxDeflection: z.strictObject({ in: positive(24), source }).optional(),
}).refine((d) => !d.highLoad || d.blocked, { path: ["blocked"], message: "a high-load diaphragm is blocked" });
export type SdpwsDiaphragm = z.infer<typeof sdpwsDiaphragmSchema>;

export type SdpwsBasis = "asd" | "strength";
export type SdpwsKind = "wind" | "seismic";

export interface Factor { readonly name: string; readonly value: number; readonly section: string }
export type Capacity =
  | { readonly ok: true; readonly plf: number; readonly factors: readonly Factor[]; readonly how: string }
  | { readonly ok: false; readonly why: string };

const round = (v: number, n = 3) => Number(v.toFixed(n));

/** §4.1.4: from nominal to ASD allowable (divide by 2.8 or 2.0) or LRFD resistance (times 0.50 or 0.80). */
export function designFactor(basis: SdpwsBasis, kind: SdpwsKind): Factor {
  if (basis === "asd") return kind === "seismic" ? { name: "ASD seismic 1/2.8", value: 1 / 2.8, section: "4.1.4" } : { name: "ASD wind 1/2.0", value: 1 / 2, section: "4.1.4" };
  return kind === "seismic" ? { name: "LRFD seismic 0.50", value: 0.5, section: "4.1.4" } : { name: "LRFD wind 0.80", value: 0.8, section: "4.1.4" };
}

/** Tables 4.3A, 4.2A and 4.2C, the specific gravity footnote: 1 − (0.5 − G), never more than 1. */
export const gravityFactor = (gv: number, table: string): Factor => ({ name: `specific gravity ${round(Math.min(1, 1 - (0.5 - gv)), 2)}`, value: Math.min(1, 1 - (0.5 - gv)), section: `${table} footnote on G` });

/** Table 4.3.3: the greatest height to width of a wood structural panel wall. */
export const wallAspectLimit = (blocked: boolean): number => (blocked ? 3.5 : 2);
/** The same for a stated wall: gypsum board alone is held to 2:1, and over 1.5:1 it has to be blocked (note 1). */
export const wallAspectOf = (w: SdpwsWall): number => (w.gypsum ? (w.blocked ? 2 : 1.5) : wallAspectLimit(wallBlocked(w)));
/** §4.3.2.3: the most a perforated wall's sheathing may be counted for, and its greatest height. */
export const SDPWS_PERFORATED = { maxNominalPlf: 2435, maxHeightFt: 20 } as const;
/** §4.3.2.2(2). */
export const SDPWS_FTAO_MIN_PIER_FT = 2;
/** §4.2.6.1: a diaphragm edge no farther than this past its outer line is not held to the open front rules. */
export const OPEN_FRONT_EXEMPT_FT = 6;
/** Table 4.2.2: the greatest length to width of a wood structural panel diaphragm. */
export const diaphragmAspectLimit = (blocked: boolean): number => (blocked ? 4 : 3);

/** Table 4.3.5.3, by greatest stud spacing: nails at 6 in, and at 12 in, along intermediate framing. */
const C_UB: readonly { readonly stud: number; readonly at6: number; readonly at12: number }[] = [
  { stud: 12, at6: 1, at12: 0.8 },
  { stud: 16, at6: 0.8, at12: 0.6 },
  { stud: 20, at6: 0.6, at12: 0.5 },
  { stud: 24, at6: 0.5, at12: 0.4 },
];
export function unblockedFactor(studSpacingIn: number, fieldIn: number): Factor | null {
  const row = C_UB.find((r) => studSpacingIn <= r.stud + 1e-9);
  if (!row || fieldIn > 12 + 1e-9) return null;
  const value = fieldIn <= 6 + 1e-9 ? row.at6 : row.at12;
  return { name: `unblocked Cub ${value} on vn for studs at 24 in, nails at 6 in`, value, section: "4.3.5.3" };
}

/**
 * The factor for a wall steeper than 2:1. Alone in its line it takes §4.3.3.2's 1.25 − 0.125 h/b. Sharing a line, its
 * force is shared in proportion to capacity, which §4.3.5.5.1 exception 1 allows only with 2b/h in place of that.
 */
export function aspectFactor(aspect: number, sharesLine: boolean): Factor | null {
  if (aspect <= 2 + 1e-9) return null;
  return sharesLine
    ? { name: `2b/h ${round(2 / aspect)}`, value: 2 / aspect, section: "4.3.5.5.1 exception 1" }
    : { name: `aspect ratio ${round(1.25 - 0.125 * aspect)}`, value: 1.25 - 0.125 * aspect, section: "4.3.3.2" };
}

type Adjusted = { readonly ok: true; readonly factors: readonly Factor[] } | { readonly ok: false; readonly why: string };
/** What one wood structural panel face's vn is multiplied by. */
function faceFactors(w: SdpwsWall, face: { readonly nail: SdpwsWall["nail"]; readonly blocked: boolean }): Adjusted {
  const factors: Factor[] = [];
  // Table 4.3C's rows are for their own blocking and spacing, and it has no footnote on G.
  if (w.gypsum) return { ok: true, factors };
  const sg = gravityFactor(w.g.value, "Table 4.3A");
  if (sg.value < 1) factors.push(sg);
  if (/^10d common$/.test(face.nail.size)) {
    if (!w.holdDownFace) return { ok: false, why: "state holdDownFace: Table 4.3A footnote 10 multiplies vn by 0.92 where 10d common nails meet a hold-down on the inside face of the end post" };
    if (w.holdDownFace === "inside") factors.push({ name: "inside hold-down 0.92", value: 0.92, section: "Table 4.3A footnote 10" });
  }
  if (!face.blocked) {
    const ub = unblockedFactor(w.studSpacingIn, face.nail.fieldIn);
    if (!ub) return { ok: false, why: "Table 4.3.5.3 has no factor for an unblocked wall with studs over 24 in or intermediate nails over 12 in on centre" };
    factors.push(ub);
  }
  return { ok: true, factors };
}

/** Both wood structural panel faces' blocking: a wall is as slender as its less blocked face allows (Table 4.3.3). */
export const wallBlocked = (w: SdpwsWall): boolean => w.blocked && (w.otherFace?.kind !== "wood_structural_panel" || w.otherFace.blocked);

/**
 * §4.3.5.4: vn(c) and Ga(c) of a wall sheathed on both faces, on the two faces' own values.
 *
 * Alike (wood structural panels, both blocked): Ga(c) is the sum, and vn(c) is Ga(c) times the smaller of the two
 * faces' vn/Ga, since they rack together and the first to reach its strength governs (4.3.5.4.1). Unlike: twice the
 * weaker or the stronger alone, whichever is more, with the Ga that goes with it (4.3.5.4.2); in wind, panels with
 * gypsum wallboard opposite add. `ga` is null where a face states none, or where it would be an unblocked face's.
 */
export interface CombinedFaces { readonly plf: number; readonly ga: number | null; readonly alike: boolean; readonly how: string; readonly section: string }
export function combineFaces(w: SdpwsWall, first: number, second: number, kind: SdpwsKind): CombinedFaces | { readonly why: string } {
  const o = w.otherFace;
  if (!o) return { why: "it is sheathed on one face" };
  const [g1, g2] = [w.ga?.kipsPerIn ?? null, o.ga?.kipsPerIn ?? null];
  const each = `${round(first, 1)} and ${round(second, 1)} plf`;
  if (o.kind === "wood_structural_panel" && w.blocked === o.blocked) {
    if (!w.blocked) return { why: "both faces are unblocked, which isn't worked out here" };
    if (g1 === null || g2 === null) return { why: "state ga for each face: the shear two like faces take together turns on it (Eq. 4.3-4)" };
    const k = Math.min(first / g1, second / g2);
    return { plf: k * (g1 + g2), ga: g1 + g2, alike: true, how: `faces of ${each}, Ga ${g1} and ${g2} kips/in: ${round(k, 2)} x ${round(g1 + g2, 2)}`, section: "4.3.5.4.1" };
  }
  // Gypsum board on both faces, blocked alike.
  if (w.gypsum && o.kind === "gypsum_wallboard" && w.blocked === o.blocked) {
    if (g1 === null || g2 === null) return { why: "state ga for each face: the shear two like faces take together turns on it (Eq. 4.3-4)" };
    const k = Math.min(first / g1, second / g2);
    return { plf: k * (g1 + g2), ga: g1 + g2, alike: true, how: `gypsum faces of ${each}, Ga ${g1} and ${g2} kips/in: ${round(k, 2)} x ${round(g1 + g2, 2)}`, section: "4.3.5.4.1" };
  }
  const firstWeaker = first < second;
  const [weak, strong] = firstWeaker ? [first, second] : [second, first];
  const twice = 2 * weak >= strong;
  const [gWeak, gStrong] = firstWeaker ? [g1, g2] : [g2, g1];
  const governs = (twice ? firstWeaker : !firstWeaker) ? w : o;
  const own = twice ? gWeak : gStrong;
  const ga = governs.blocked || o.kind === "gypsum_wallboard" ? own && own * (twice ? 2 : 1) : null;
  if (kind === "wind" && o.kind === "gypsum_wallboard" && !w.gypsum) return { plf: first + second, ga, alike: false, how: `panels ${round(first, 1)} + gypsum ${round(second, 1)} plf in wind`, section: "4.3.5.4.2 exception" };
  return { plf: Math.max(2 * weak, strong), ga, alike: false, how: `unlike faces of ${each}: ${twice ? "twice the weaker" : "the stronger alone"}`, section: "4.3.5.4.2" };
}
/** The wall's nominal unit shear as the tables give it, both faces together: what the standard's caps on vn are read against. */
export function tabulatedNominal(w: SdpwsWall, kind: SdpwsKind = "wind"): number {
  const c = w.otherFace ? combineFaces(w, w.nominal.plf, w.otherFace.nominal.plf, kind) : null;
  return c && "plf" in c ? c.plf : w.nominal.plf + (w.otherFace?.nominal.plf ?? 0);
}

/** What the load is, for the walls whose capacity turns on it: gypsum opposite panels adds only in wind. `whole`: its openings are taken with it. */
export interface WallUse { readonly kind?: SdpwsKind; readonly whole?: boolean; readonly sdc?: string | null }
export type WallAdjustments = { readonly ok: true; readonly factors: readonly Factor[]; readonly nominal: number; /** What the factors start from, and how it came about. */ readonly from: number; readonly how: string } | { readonly ok: false; readonly why: string };
/** vn, and the factors on it that don't depend on the load duration or format: what a line's force is shared by. */
export function wallAdjustments(w: SdpwsWall, aspect: number, sharesLine: boolean, use: WallUse = {}): WallAdjustments {
  const kind = use.kind ?? "seismic";
  const own = faceFactors(w, w);
  if (!own.ok) return own;
  const blocked = wallBlocked(w);
  if (w.gypsum) {
    if (use.whole) return { ok: false, why: "a wall taken whole with its openings is for wood structural panels (SDPWS 4.3.2.2, 4.3.2.3), and this one is gypsum board" };
    if (aspect > wallAspectOf(w) + 1e-9) return { ok: false, why: `its aspect ratio ${round(aspect, 2)} is over the ${wallAspectOf(w)}:1 of Table 4.3.3 for ${w.blocked ? "a" : "an unblocked"} gypsum board wall` };
    if (kind === "seismic" && use.sdc === null) return { ok: false, why: "state the Seismic Design Category: SDPWS 4.3.7.5 allows a gypsum board wall seismic force only in A to D" };
    if (kind === "seismic" && use.sdc && /^[EF]/.test(use.sdc)) return { ok: false, why: `SDPWS 4.3.7.5 gives a gypsum board wall no seismic force in Seismic Design Category ${use.sdc}` };
  } else if (aspect > wallAspectLimit(blocked) + 1e-9) return { ok: false, why: `its aspect ratio ${round(aspect, 2)} is over the ${wallAspectLimit(blocked)}:1 of Table 4.3.3 for ${blocked ? "a blocked" : "an unblocked"} wall` };
  const af = aspectFactor(aspect, sharesLine);
  const times = (v: number, f: readonly Factor[]) => f.reduce((p, x) => p * x.value, v);
  const single = (note = ""): WallAdjustments => { const factors = [...own.factors, ...(af ? [af] : [])]; return { ok: true, factors, nominal: times(w.nominal.plf, factors), from: w.nominal.plf, how: `vn ${w.nominal.plf} plf${note}` }; };
  const o = w.otherFace;
  if (!o) return single();
  if (o.kind === "gypsum_wallboard" && !w.gypsum) {
    if (use.whole) return { ok: false, why: "gypsum wallboard opposite the panels isn't worked out for a wall taken whole with its openings: leave the gypsum face out" };
    // Table 4.3.3 and its notes: gypsum's own limit, but 3.5 in wind opposite blocked panels.
    const most = kind === "wind" && w.blocked ? 3.5 : o.blocked ? 2 : 1.5;
    if (aspect > most + 1e-9) return single(` (gypsum face not counted: past ${most}:1, Table 4.3.3)`);
    if (kind === "seismic" && use.sdc && /^[EF]/.test(use.sdc)) return single(" (gypsum face not counted in this seismic design category, 4.3.7.5)");
  }
  const other: Adjusted = o.kind === "wood_structural_panel" ? faceFactors(w, o) : { ok: true, factors: [] };
  if (!other.ok) return other;
  const c = combineFaces(w, times(w.nominal.plf, own.factors), times(o.nominal.plf, other.factors), kind);
  if ("why" in c) return { ok: false, why: c.why };
  if (sharesLine && !c.alike) return { ok: false, why: "its two faces are unlike, and SDPWS 4.3.5.5.1 shares a line's force by strength only among walls whose faces are alike. Put it alone in its line, or count one face" };
  const said = [...new Set([...own.factors, ...other.factors].map((f) => `${f.name} (${f.section})`))];
  return { ok: true, factors: af ? [af] : [], nominal: c.plf * (af?.value ?? 1), from: c.plf, how: `vn ${round(c.plf, 1)} plf both faces (${c.how}; ${c.section}${said.length ? `; each face x ${said.join(", x ")}` : ""})` };
}

const howText = (vn: string, factors: readonly Factor[]) => `${vn}${factors.map((f) => ` x ${f.name} (${f.section})`).join("")}`;

export function wallCapacity(w: SdpwsWall, at: { readonly basis: SdpwsBasis; readonly kind: SdpwsKind; readonly aspect: number; readonly sharesLine: boolean; readonly whole?: boolean; readonly sdc?: string | null }): Capacity {
  const adj = wallAdjustments(w, at.aspect, at.sharesLine, at);
  if (!adj.ok) return adj;
  const factors = [...adj.factors, designFactor(at.basis, at.kind)];
  return { ok: true, plf: factors.reduce((v, f) => v * f.value, adj.from), factors, how: howText(adj.how, factors) };
}

export function diaphragmCapacity(d: SdpwsDiaphragm, at: { readonly basis: SdpwsBasis; readonly kind: SdpwsKind; readonly dir: "x" | "y" }): Capacity {
  const n = d.nominal[at.dir];
  if (!n) return { ok: false, why: `no nominal unit shear is stated for load in ${at.dir}` };
  const sg = gravityFactor(d.g.value, d.highLoad ? "Table 4.2B" : d.blocked ? "Table 4.2A" : "Table 4.2C");
  const factors = [...(sg.value < 1 ? [sg] : []), designFactor(at.basis, at.kind)];
  return { ok: true, plf: factors.reduce((v, f) => v * f.value, n.plf), factors, how: howText(`vn ${n.plf} plf`, factors) };
}

/** A condition of the assembly that isn't met (error) or can't be told from what is stated (warning). Either way the table's vn and Ga don't apply. */
export interface Condition { readonly code: string; readonly severity: "error" | "warning"; readonly message: string; readonly section: string }

/** Why a capacity or a stiffness read from the tables can't be used for this assembly, or null. */
export const conditionsRefusal = (cs: readonly Condition[]): string | null => (cs.length ? cs.map((c) => `${c.message} (SDPWS ${c.section})`).join("; ") : null);

/** §4.3.5.3, §4.3.6.1 and §4.3.7.1: what the standard asks of the assembly, against what is stated. */
export function wallConditions(w: SdpwsWall, at: { readonly heightFt: number; readonly sdc: string | null }): Condition[] {
  const out: Condition[] = [];
  const add = (code: string, severity: Condition["severity"], section: string, message: string) => out.push({ code, severity, section, message });
  const other = w.otherFace?.kind === "wood_structural_panel" ? w.otherFace : null;
  if (w.studSpacingIn > 24 + 1e-9) add("stud-spacing", "error", "4.3.7.1(6)", `studs at ${w.studSpacingIn} in are over the 24 in maximum`);
  if (w.edgeFramingIn < 2) add("edge-framing", "error", "4.3.6.1", "framing under 2 in nominal is not permitted");
  if (w.gypsum) {
    if (!w.gypsum.endJointsStaggered) add("gypsum-joints", "error", "4.3.7.5", "the end joints of its gypsum courses are not staggered");
    if (w.gypsum.edgeDistanceIn < 0.375 - 1e-9) add("gypsum-edge", "error", "4.3.7.5", `its fasteners are ${w.gypsum.edgeDistanceIn} in from the board's edges, under 3/8 in`);
    return out;
  }
  for (const [face, on] of [[w, ""], ...(other ? [[other, " on the other face"] as const] : [])] as const) {
    if (face.nail.edgeIn > 6 + 1e-9) add("edge-nailing", "error", "4.3.7.1(2)", `panel edge nails at ${face.nail.edgeIn} in${on} are over the 6 in maximum`);
    const field = face.thicknessIn > 7 / 16 + 1e-9 || w.studSpacingIn < 24 - 1e-9 ? 12 : 6;
    if (face.nail.fieldIn > field + 1e-9) add("field-nailing", "error", "4.3.7.1(3)", `intermediate nails at ${face.nail.fieldIn} in${on} are over the ${field} in maximum for a ${face.thicknessIn} in panel on studs at ${w.studSpacingIn} in`);
    if (!face.blocked && Math.abs(face.nail.edgeIn - 6) > 1e-9) add("unblocked-nailing", "error", "4.3.7.1(1)", `an unblocked wall is nailed at 6 in along supported edges, not ${face.nail.edgeIn} in${on}`);
  }
  if (other && (w.nail.edgeIn < 6 - 1e-9 || other.nail.edgeIn < 6 - 1e-9) && w.edgeFramingIn < 3 && other.jointsOffset !== true) add(other.jointsOffset === false ? "face-joints" : "face-joints-unstated", other.jointsOffset === false ? "error" : "warning", "Table 4.3A footnote 6", `panels on both faces with edge nails under 6 in need their joints on different studs, or 3 in nominal framing there with staggered nails: ${other.jointsOffset === false ? "neither is stated" : "state otherFace.jointsOffset"}`);
  if (!wallBlocked(w)) {
    if (at.heightFt > 16 + 1e-6) add("unblocked-height", "error", "4.3.5.3", `an unblocked wall may be at most 16 ft high; this one is ${round(at.heightFt, 1)} ft`);
  }
  if (w.edgeFramingIn < 3) {
    const nails = [w.nail, ...(other ? [other.nail] : [])];
    const vn = Math.max(w.nominal.plf, other?.nominal.plf ?? 0);
    const why = nails.some((n) => n.edgeIn <= 2 + 1e-9) ? "edge nails at 2 in" : nails.some((n) => /^10d common$/.test(n.size) && n.edgeIn <= 3 + 1e-9) ? "10d common edge nails at 3 in or less" : null;
    if (why) add("edge-framing", "error", "4.3.7.1(5)", `${why} needs 3 in nominal framing (or two fastened 2x members) at adjoining panel edges, and ${w.edgeFramingIn} in is stated`);
    else if (vn > 980) {
      if (at.sdc === null) add("sdc-unstated", "warning", "4.3.7.1(5)", `vn of ${vn} plf is over 980 plf: state the Seismic Design Category, since D, E and F need 3 in nominal framing at adjoining panel edges`);
      else if (/^[DEF]/.test(at.sdc)) add("edge-framing", "error", "4.3.7.1(5)", `vn of ${vn} plf is over 980 plf in Seismic Design Category ${at.sdc}: it needs 3 in nominal framing at adjoining panel edges, and ${w.edgeFramingIn} in is stated`);
    }
  }
  return out;
}

/** A shear wall's bolts to its foundation, as stated: what §4.3.6.4.3 asks of their washers. */
export const sdpwsAnchorBoltsSchema = z.strictObject({
  diameterIn: positive(3),
  washer: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("plate"), thicknessIn: positive(2), widthIn: positive(12), lengthIn: positive(24),
      /** A diagonal slot in it, and whether a standard cut washer sits between it and the nut. */
      slot: z.strictObject({ widthIn: positive(4), lengthIn: positive(6), cutWasher: z.boolean() }).optional(),
      /** From the washer to the bottom plate's edge at the first face, and at the other. */
      toEdgeIn: z.strictObject({ first: z.number().finite().nonnegative().max(12), other: z.number().finite().nonnegative().max(12).optional() }),
    }),
    /** A standard cut washer. `upliftIgnoresDead`: the end anchorage is sized with no dead load against overturning. */
    z.strictObject({ kind: z.literal("cut"), shearOnly: z.boolean(), upliftIgnoresDead: z.boolean() }),
  ]),
  source,
});
export type SdpwsAnchorBolts = z.infer<typeof sdpwsAnchorBoltsSchema>;
export function anchorConditions(b: SdpwsAnchorBolts, w: SdpwsWall, at: { readonly aspect: number; readonly segmented: boolean }): Condition[] {
  const out: Condition[] = [];
  const add = (section: string, message: string) => out.push({ code: "anchor-washer", severity: "error", section, message });
  const ITEM = "4.3.6.4.3";
  const p = b.washer;
  if (p.kind === "cut") {
    const vn = tabulatedNominal(w);
    const not = [...(p.shearOnly ? [] : ["the bolts resist more than shear"]), ...(at.segmented ? [] : ["the wall is taken whole with its openings"]), ...(p.upliftIgnoresDead ? [] : ["the end anchorage counts on dead load"]), ...(at.aspect > 2 + 1e-9 ? [`the wall is ${round(at.aspect, 2)}:1, over 2:1`] : []), ...(vn > 1370 ? [`vn of ${round(vn, 0)} plf is over 1370 plf`] : [])];
    if (not.length) add(`${ITEM} exception`, `its anchor bolts need plate washers, not cut washers: ${not.join("; ")}`);
    return out;
  }
  if (p.thicknessIn < 0.229 - 1e-9 || p.widthIn < 3 - 1e-9 || p.lengthIn < 3 - 1e-9) add(ITEM, `its plate washers are ${p.thicknessIn} x ${p.widthIn} x ${p.lengthIn} in, under 0.229 x 3 x 3 in`);
  if (p.slot && (p.slot.widthIn > b.diameterIn + 3 / 16 + 1e-9 || p.slot.lengthIn > 1.75 + 1e-9 || !p.slot.cutWasher)) add(ITEM, "its slotted plate washers need a slot at most 3/16 in wider than the bolt and 1-3/4 in long, with a standard cut washer under the nut");
  if (w.nominal.plf > 400 && p.toEdgeIn.first > 0.5 + 1e-9) add(ITEM, `its plate washers stop ${p.toEdgeIn.first} in from the bottom plate's sheathed edge, over 1/2 in with vn over 400 plf`);
  if ((w.otherFace?.nominal.plf ?? 0) > 400 && !((p.toEdgeIn.other ?? Infinity) <= 0.5 + 1e-9)) add(ITEM, `its plate washers ${p.toEdgeIn.other === undefined ? "don't say how far they stop from" : `stop ${p.toEdgeIn.other} in from`} the bottom plate's other sheathed edge: within 1/2 in where that face's vn is over 400 plf too`);
  return out;
}

/**
 * §4.2.8.1.1: what the standard asks of the diaphragm's nailing, for load in one direction (vn is stated by direction).
 *
 * Item 3: 3 in nominal framing at adjoining panel edges under edge nails at 2-1/2 in or less, or 10d common at 3 in.
 * Its exception is for 10d common at 3 in only: 2 in framing may stay at the adjoining edges that are not continuous
 * where vn is held to the table's values for a 2 in nailed face. So both have to be stated: what is at the continuous
 * edges, and which row vn was read for.
 */
export function diaphragmConditions(d: SdpwsDiaphragm, dir: "x" | "y"): Condition[] {
  const out: Condition[] = [];
  const add = (code: string, severity: Condition["severity"], section: string, message: string) => out.push({ code, severity, section, message });
  if (d.nail.edgeIn > 6 + 1e-9) add("edge-nailing", "error", "4.2.8.1.1(2)", `panel edge nails at ${d.nail.edgeIn} in are over the 6 in maximum`);
  const field = d.framingSpacingIn >= 48 - 1e-9 ? 6 : 12;
  const h = d.highLoad;
  if (h) {
    const AT = "4.2.8.1.2";
    const wide = d.framingSpacingIn > 32 + 1e-9 ? 6 : 12;
    if (d.nail.fieldIn > wide + 1e-9) add("field-nailing", "error", `${AT}(2)`, `intermediate nails at ${d.nail.fieldIn} in are over the ${wide} in maximum for framing at ${d.framingSpacingIn} in`);
    if (!h.fullPanels) add("panel-size", "error", `${AT}(1)`, "panels under 4 x 8 ft are allowed only at boundaries and changes in framing");
    if (h.edgeDistanceIn < 0.375 - 1e-9) add("edge-distance", "error", `${AT}(2)`, `nails ${h.edgeDistanceIn} in from the panel edges are under 3/8 in`);
    if (!h.linesEvenAndStaggered) add("nail-lines", "error", `${AT}(3)`, "the lines of nails have to be equally spaced, with nails at 3 in or less staggered in each line");
    if (h.framingDepthIn < 3) add("framing-depth", "error", `${AT}(4)`, `framing ${h.framingDepthIn} in deep is under the 3 in nominal the nails need`);
    if (h.boundaryFramingIn < 3) add("edge-framing", "error", `${AT}(5)`, `${h.boundaryFramingIn} in nominal framing at boundaries is under 3 in`);
    if (d.edgeFramingIn === undefined) add("edge-framing-unstated", "warning", `${AT}(5)`, "a high-load diaphragm needs 3 in nominal framing at adjoining panel edges: state edgeFramingIn");
    else if (d.edgeFramingIn < 3) add("edge-framing", "error", `${AT}(5)`, `${d.edgeFramingIn} in nominal framing at adjoining panel edges is under 3 in`);
    return out;
  }
  if (d.nail.fieldIn > field + 1e-9) add("field-nailing", "error", "4.2.8.1.1(2)", `intermediate nails at ${d.nail.fieldIn} in are over the ${field} in maximum for framing at ${d.framingSpacingIn} in`);

  const edge = d.edgeFramingIn;
  const continuous = d.continuousEdgeFramingIn;
  const face = d.nominal[dir]?.faceIn;
  const ITEM = "4.2.8.1.1(3)";
  if ((edge !== undefined && edge < 2) || (continuous !== undefined && continuous > 0 && continuous < 2)) {
    add("edge-framing", "error", ITEM, "framing under 2 in nominal is not permitted");
    return out;
  }
  const tight = d.nail.edgeIn <= 2.5 + 1e-9;
  const tenD = !tight && /^10d common$/.test(d.nail.size) && d.nail.edgeIn <= 3 + 1e-9;
  if (tight || tenD) {
    const need = `${tight ? "edge nails at 2-1/2 in or less" : "10d common edge nails at 3 in"} need 3 in nominal framing and staggered nails at adjoining panel edges`;
    if (edge === undefined) {
      add("edge-framing-unstated", "warning", ITEM, `${need}: state edgeFramingIn`);
      return out;
    }
    if (continuous !== undefined && continuous > 0 && continuous < 3) add("edge-framing", "error", ITEM, `${need}, and ${continuous} in is stated at the continuous edges`);
    else if (edge < 3 && tight) add("edge-framing", "error", ITEM, `${need}, and ${edge} in is stated`);
    else if (edge < 3) {
      if (continuous === undefined) add("edge-continuity-unstated", "warning", `${ITEM} exception`, `${need}; ${edge} in is allowed only at edges that are not continuous. State continuousEdgeFramingIn, the framing at the continuous adjoining edges (0 where there are none)`);
      if (face === undefined) add("nominal-face-unstated", "warning", `${ITEM} exception`, `with ${edge} in framing vn is limited to the table's values for a 2 in nailed face: state faceIn, the nailed face the vn for load in ${dir} was read for`);
    }
  }
  // Whatever the nailing, a vn read for a 3 in face is not this assembly's where a 2 in face is nailed.
  if (edge !== undefined && edge < 3 && face === 3) add("nominal-face", "error", tenD ? `${ITEM} exception` : "Table 4.2A", `the vn stated for load in ${dir} is for a 3 in nominal nailed face, and ${edge} in is stated at panel edges: use the table's value for 2 in`);
  return out;
}

/** Eq. 4.2-2 (Table 4.2.3), the free end of a uniformly loaded cantilever: 3vL'³/(EAW') + 0.5vL'/(1000Ga) + Σ(x'Δc)/W'. */
export function cantileverDeflection(d: SdpwsDiaphragm, at: { readonly dir: "x" | "y"; readonly vPlf: number; readonly lFt: number; readonly wFt: number }): DeflectionResult {
  const ga = d.nominal[at.dir]?.ga;
  const missing = [...(ga ? [] : [`ga for load in ${at.dir}`]), ...(d.chord ? [] : ["chord"]), ...(!d.splices ? ["splices (an empty list says there are none)"] : d.splices.length ? ["each splice's distance to the free end, which is not stated"] : [])];
  if (!ga || !d.chord || missing.length) return { ok: false, missing };
  const bending = (3 * at.vPlf * at.lFt ** 3) / (d.chord.ePsi * d.chord.areaIn2 * at.wFt);
  const shear = (0.5 * at.vPlf * at.lFt) / (1000 * ga);
  return { ok: true, bending, shear, slip: 0, total: bending + shear };
}

export interface Deflection {
  readonly ok: true;
  /** Inches, each term of the equation. */
  readonly bending: number;
  readonly shear: number;
  readonly slip: number;
  readonly total: number;
}
export type DeflectionResult = Deflection | { readonly ok: false; readonly missing: readonly string[] };

/**
 * Eq. 4.3-1: 8vh³/(EAb) + vh/(1000Ga) + hΔa/b. An unblocked wall's v is divided by Cub (§4.3.4.3), and its Ga is the
 * table's for studs at 24 in with nails at 6 and 12 in, which the stated source must say.
 */
export function wallDeflection(w: SdpwsWall, at: { readonly vPlf: number; readonly hFt: number; readonly bFt: number }): DeflectionResult {
  // Both faces: Ga(c), which already goes with a blocked face's own vn.
  const both = w.otherFace ? combineFaces(w, w.nominal.plf, w.otherFace.nominal.plf, "seismic") : null;
  const ga = both ? ("plf" in both ? both.ga : null) : w.ga?.kipsPerIn ?? null;
  const missing = [...(ga ? [] : [both ? "each face's ga, with the governing face blocked" : "ga"]), ...(w.chord ? [] : ["chord"]), ...(w.anchorSlip ? [] : ["anchorSlip"])];
  const ub = w.blocked || both || w.gypsum ? null : unblockedFactor(w.studSpacingIn, w.nail.fieldIn);
  if (!w.blocked && !both && !w.gypsum && !ub) missing.push("an unblocked factor");
  if (!ga || !w.chord || !w.anchorSlip || missing.length) return { ok: false, missing };
  const v = at.vPlf / (ub?.value ?? 1);
  const bending = (8 * v * at.hFt ** 3) / (w.chord.ePsi * w.chord.areaIn2 * at.bFt);
  const shear = (v * at.hFt) / (1000 * ga);
  // Stated for its own uplift, the slip grows with the force; stated alone, it is already at this wall's.
  const slip = (at.hFt * w.anchorSlip.in * (w.anchorSlip.atLb ? (at.vPlf * at.hFt) / w.anchorSlip.atLb : 1)) / at.bFt;
  return { ok: true, bending, shear, slip, total: bending + shear + slip };
}

/**
 * A force transfer wall, which SDPWS gives no equation for: APA form T555 averages every pier's own Eq. 4.3-1, pushed
 * each way. A pier pushed away from the sheathing under an opening racks over the wall's height; pushed toward it, over
 * the height from that sheathing's top to the top of the wall. `piers`: each one's length and unit shear.
 */
export function ftaoDeflection(w: SdpwsWall, at: { readonly hFt: number; readonly sillFt: number; readonly piers: readonly { readonly bFt: number; readonly vPlf: number }[] }): DeflectionResult {
  if (w.anchorSlip && !w.anchorSlip.atLb) return { ok: false, missing: ["the uplift its anchorSlip is for (atLb): each pier of a force transfer wall has its own"] };
  const last = at.piers.length - 1;
  const ways = at.piers.flatMap((p, k) => [k === last, k === 0].map((away) => wallDeflection(w, { vPlf: p.vPlf, hFt: away ? at.hFt : at.hFt - at.sillFt, bFt: p.bFt })));
  const missing = ways.flatMap((r) => (r.ok ? [] : r.missing));
  if (missing.length || !ways.length) return { ok: false, missing: [...new Set(missing)] };
  const mean = (of: (r: Deflection) => number) => ways.reduce((t, r) => t + (r.ok ? of(r) : 0), 0) / ways.length;
  return { ok: true, bending: mean((r) => r.bending), shear: mean((r) => r.shear), slip: mean((r) => r.slip), total: mean((r) => r.total) };
}

/** Eq. 4.2-1 (Table 4.2.3), a uniformly loaded simple span: 5vL³/(8EAW) + 0.25vL/(1000Ga) + Σ(xΔc)/(2W). */
export function diaphragmDeflection(d: SdpwsDiaphragm, at: { readonly dir: "x" | "y"; readonly vPlf: number; readonly lFt: number; readonly wFt: number }): DeflectionResult {
  const ga = d.nominal[at.dir]?.ga;
  const missing = [...(ga ? [] : [`ga for load in ${at.dir}`]), ...(d.chord ? [] : ["chord"]), ...(d.splices ? [] : ["splices (an empty list says there are none)"])];
  if (!ga || !d.chord || !d.splices) return { ok: false, missing };
  const bending = (5 * at.vPlf * at.lFt ** 3) / (8 * d.chord.ePsi * d.chord.areaIn2 * at.wFt);
  const shear = (0.25 * at.vPlf * at.lFt) / (1000 * ga);
  const slip = d.splices.reduce((t, s) => t + s.xFt * s.slipIn, 0) / (2 * at.wFt);
  return { ok: true, bending, shear, slip, total: bending + shear + slip };
}
