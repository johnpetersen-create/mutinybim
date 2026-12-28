// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { anchorFuta, anchorInteraction, bondStrength, breakoutShear, breakoutTension, effectiveEmbedment, HEF_LIMIT_IN, PHI_BRITTLE_SHEAR, PHI_BRITTLE_TENSION, PHI_CONCRETE, PHI_POST_INSTALLED, PHI_STEEL_SHEAR, PHI_STEEL_TENSION, pryoutFactor, pulloutHeaded, pulloutHooked, SEISMIC_TENSION, sideFaceBasic, sideFaceCorner, type AnchorConcrete } from "../aci-anchors";
import { plateBearing, solePlateDetailing, type PlateRoute } from "../wood-design/sole-plate";

/**
 * One bolt of a sill plate, or one hold-down anchor, in concrete: the concrete and the steel to ACI
 * 318-19 chapter 17 on factored loads, the wood plate and its washer to the
 * NDS 2018 on service loads. The two load levels are stated apart and never
 * turned into each other.
 *
 * The bolts of a plate stand in one row and share the load by their spacing,
 * so each keeps the concrete up to half way to its neighbor. For an evenly
 * loaded row that is the group's strength divided by its bolts.
 *
 * The equations are `aci-anchors.ts`. This adds what a bolt in a row needs of
 * them: its own share of the concrete, the limits on where they hold, and what
 * a post-installed anchor's evaluation report has to state. No strength of a
 * product is known here: each is typed from its report.
 */

const pos = z.number().finite().positive();
const non = z.number().finite().nonnegative();
const words = z.string().trim().min(3).max(200);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is a date as 2026-12-31").refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d); }, "is not a day");
/** On each foot of plate. */
export const sillLoads = z.strictObject({ upliftPlf: non.max(20_000).default(0), alongPlf: non.max(20_000).default(0), acrossPlf: non.max(20_000).default(0), /** The part of the uplift that stays, for an adhesive anchor (17.5.2.2). Typed as 0 where none does. */ sustainedPlf: non.max(20_000).optional(), combination: words, source: words });

export const ANCHOR_KINDS = ["headed", "hooked", "expansion", "undercut", "screw", "adhesive"] as const;
/** ACI 318-19 17.10.5.3 (a) to (d): how the tension on an earthquake anchor is limited. */
export const SEISMIC_TENSION_WAYS = ["ductile_anchor", "attachment_yields", "nonyielding_attachment", "overstrength"] as const;
export const SEISMIC_SHEAR_WAYS = ["attachment_yields", "nonyielding_attachment", "overstrength"] as const;

export const sillAnchorDesignSchema = z.strictObject({
  fcPsi: pos.min(2500).max(10_000),
  kind: z.enum(ANCHOR_KINDS),
  /** Specified yield and tensile strength of the bolt. */
  fyPsi: pos.max(150_000), fuPsi: pos.max(200_000),
  /** Ductile by the standard's own test: at least 14 percent elongation and 30 percent reduction of area. */
  ductile: z.boolean(),
  threadsPerIn: pos.max(40).optional(),
  /** Headed: the bearing area of the head or nut and plate, less the bolt's own. */
  headAreaIn2: pos.max(50).optional(),
  /** Hooked: from the inside of the shaft to the tip. */
  hookIn: pos.max(12).optional(),
  /** Post-installed: from the product's evaluation report. Every strength is for the concrete it goes in. */
  report: z.strictObject({
    name: words, category: z.enum(["1", "2", "3"]), pulloutLb: pos.optional(), criticalEdgeIn: pos.optional(), seismic: z.boolean(),
    number: z.string().trim().min(2).max(60).optional(), standard: z.enum(["ACI 355.2", "ACI 355.4"]).optional(),
    /** The report's last day, and the day it was looked up. */
    expires: day.optional(), checkedOn: day.optional(),
    /** Qualified for cracked concrete. */
    cracked: z.boolean().optional(),
    /** Breakout k for cracked and for uncracked concrete. Left out: 17, and 1.4 times it uncracked (17.6.2.2.1, 17.6.2.5.1). */
    kCracked: pos.min(7).max(24).optional(), kUncracked: pos.min(7).max(24).optional(),
    /** Adhesive: characteristic bond stress for the hole, temperature and inspection stated below. */
    bond: z.strictObject({ crackedPsi: pos.max(5000).optional(), uncrackedPsi: pos.max(5000), conditions: words }).optional(),
    steelShearLb: pos.optional(),
    /** Expansion: set by torque or by driving a sleeve. */
    setBy: z.enum(["torque", "displacement"]).optional(),
    /** The report's own least distances, where its tests allow less than the standard's. */
    least: z.strictObject({ spacingIn: pos.max(60), edgeIn: pos.max(60), thicknessIn: pos.max(60) }).optional(),
    /** From the simulated earthquake tests (17.10.3). */
    seismicValues: z.strictObject({ pulloutLb: pos.optional(), bondPsi: pos.max(5000).optional(), steelShearLb: pos.optional() }).optional(),
    /** Qualified to be put in sideways or overhead under a load that stays (17.2.3). */
    anyDirection: z.boolean().optional(),
  }).optional(),
  /** Adhesive: how it is put in. */
  installation: z.strictObject({ concreteAgeDays: pos.max(40_000), direction: z.enum(["down", "horizontal", "up"]), source: words }).optional(),
  /** Largest aggregate, for a post-installed anchor's least edge distance. */
  aggregateIn: pos.max(3).optional(),
  /** Set on a built-up grout pad: the steel in shear takes 0.80 (17.7.1.2.1). */
  groutPad: z.boolean().optional(),
  /** Only where an analysis shows the concrete stays uncracked at service loads. */
  uncracked: words.optional(),
  lightweight: pos.max(1).default(1),
  /** The top of the wall, footing or slab is taken as unreinforced around the bolt unless this names the bars. */
  supplementary: words.optional(),
  plate: z.strictObject({
    specificGravity: z.number().min(0.3).max(0.75), fcPerpPsi: pos.max(2000), fybPsi: pos.max(150_000).default(45_000), source: words,
    /** Load duration for the lateral check. Wet service and temperature factors for bolts and for bearing. */
    cd: pos.max(1.6), cmLateral: pos.max(1).default(1), cmBearing: pos.max(1).default(1), ct: pos.max(1).default(1),
  }),
  seismic: z.strictObject({
    category: z.enum(["C", "D", "E", "F"]),
    /** Earthquake is more than a fifth of the tension, or of the shear, in the combination stated. */
    tension: z.boolean(), shear: z.boolean(),
    tensionWay: z.strictObject({ way: z.enum(SEISMIC_TENSION_WAYS), source: words }).optional(),
    shearWay: z.strictObject({ way: z.enum(SEISMIC_SHEAR_WAYS), source: words }).optional(),
    /** IBC 2021 1905.1.8 exception 1: wood sill bolts held to the NDS instead. Names the record that adopts it. */
    woodSill: words.optional(),
  }).optional(),
});
/** The same without a wood plate: a hold-down's anchor. */
export const concreteAnchorDesignSchema = sillAnchorDesignSchema.omit({ plate: true }).strict();
export type ConcreteAnchorDesign = z.output<typeof concreteAnchorDesignSchema>;
export type SillAnchorDesign = z.output<typeof sillAnchorDesignSchema>;
export type SillAnchorDesignInput = z.input<typeof sillAnchorDesignSchema>;
export type SillLoads = z.output<typeof sillLoads>;
export interface SillWasher { readonly widthIn: number; readonly lengthIn: number; readonly holeIn: number; readonly thicknessIn?: number | undefined; readonly slotIn?: number | undefined; readonly cutWasher?: boolean | undefined }

/** Where one bolt stands. Distances from its center, inches; Infinity where there is no edge or neighbor. */
export interface AnchorPlace {
  readonly diameterIn: number; readonly embedIn: number;
  readonly faceNearIn: number; readonly faceFarIn: number; readonly endLeftIn: number; readonly endRightIn: number;
  readonly spacingLeftIn: number; readonly spacingRightIn: number;
  /** Concrete under the plate, straight down. */
  readonly depthIn: number;
  /** Bolt center to the end and side of the plate, and the length of plate it holds. */
  readonly shareFt: number;
  readonly plateThicknessIn: number; readonly plateWidthIn: number;
  readonly plateEndIn: number; readonly plateSideIn: number;
  /** To the farther neighbor in the plate's own row, where another anchor stands nearer in the concrete. */
  readonly plateNextIn?: number;
}
export interface AnchorItem {
  readonly key: string; readonly label: string; readonly status: "met" | "over" | "not_checked"; readonly demand: number; readonly capacity: number | null; readonly unit: "lb" | "in" | "1";
  /** Demand over capacity. Null for a dimension rule or one not checked. */
  readonly ratio: number | null; readonly clause: string; readonly combination: string; readonly why: string;
}

const ACI = "ACI 318-19 ", NDS = "NDS 2018 ";
const THREADS: Readonly<Record<string, number>> = { "0.5": 13, "0.625": 11, "0.75": 10, "0.875": 9, "1": 8 };
const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
const n2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "none");

/** NDS 2018 12.3.1: a bolt in single shear, wood side member on concrete. `perp`: load across the grain. */
export function sillBoltLateralLb(i: { readonly diameterIn: number; readonly plateThicknessIn: number; readonly embedIn: number; readonly specificGravity: number; readonly fybPsi: number }, perp: boolean): { readonly z: number; readonly mode: string } {
  const d = i.diameterIn, ls = i.plateThicknessIn, lm = i.embedIn, fyb = i.fybPsi;
  const fem = 7500, fes = perp ? (6100 * i.specificGravity ** 1.45) / Math.sqrt(d) : 11_200 * i.specificGravity;
  const re = fem / fes, rt = lm / ls, k = perp ? 1.25 : 1;
  const k1 = (Math.sqrt(re + 2 * re ** 2 * (1 + rt + rt ** 2) + rt ** 2 * re ** 3) - re * (1 + rt)) / (1 + re);
  const k2 = -1 + Math.sqrt(2 * (1 + re) + (2 * fyb * (1 + 2 * re) * d ** 2) / (3 * fem * lm ** 2));
  const k3 = -1 + Math.sqrt((2 * (1 + re)) / re + (2 * fyb * (2 + re) * d ** 2) / (3 * fem * ls ** 2));
  const modes: readonly (readonly [string, number])[] = [
    ["Im", (d * lm * fem) / (4 * k)], ["Is", (d * ls * fes) / (4 * k)], ["II", (k1 * d * ls * fes) / (3.6 * k)],
    ["IIIm", (k2 * d * lm * fem) / ((1 + 2 * re) * 3.2 * k)], ["IIIs", (k3 * d * ls * fem) / ((2 + re) * 3.2 * k)], ["IV", ((d * d) / (3.2 * k)) * Math.sqrt((2 * fem * fyb) / (3 * (1 + re)))],
  ];
  const [mode, z] = modes.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { z, mode };
}

const isPost = (kind: SillAnchorDesign["kind"]): boolean => kind !== "headed" && kind !== "hooked";
type Mix = Pick<SillAnchorDesign, "fcPsi" | "lightweight" | "uncracked"> & { readonly kind?: SillAnchorDesign["kind"] };
/**
 * The concrete as an anchor of this kind may count on it. Table 17.2.4.1: in
 * lightweight concrete an expansion, screw or adhesive anchor takes 0.8 of the
 * stated factor, and bond 0.6. 17.3.1: no more than 8,000 psi for one put in later.
 */
export function anchorConcrete(d: Mix, mode: "concrete" | "bond" = "concrete"): AnchorConcrete {
  const kind = d.kind ?? "headed", part = d.lightweight >= 1 ? 1 : mode === "bond" ? 0.6 : kind === "expansion" || kind === "screw" || kind === "adhesive" ? 0.8 : 1;
  return { fcPsi: Math.min(d.fcPsi, isPost(kind) ? 8000 : 10_000), lambda: d.lightweight * part, cracked: d.uncracked === undefined };
}
/** Table 17.9.5: the critical edge distance against splitting where the report gives none. */
export const defaultCriticalEdgeIn = (kind: SillAnchorDesign["kind"], hefIn: number): number => (kind === "adhesive" ? 2 : kind === "undercut" ? 2.5 : 4) * hefIn;

/** ACI 318-19 17.6.2: breakout in tension, nominal, on the concrete this bolt keeps. */
export function tensionBreakoutLb(d: Pick<SillAnchorDesign, "fcPsi" | "kind" | "lightweight" | "uncracked" | "report">, p: AnchorPlace): { readonly lb: number; readonly hef: number; readonly areaIn2: number } {
  const edges = [p.faceNearIn, p.faceFarIn, p.endLeftIn, p.endRightIn];
  const widest = Math.max(...[p.spacingLeftIn, p.spacingRightIn].filter(Number.isFinite), 0);
  const hef = effectiveEmbedment(p.embedIn, edges, widest <= 3 * p.embedIn ? widest : 0);
  const r = 1.5 * hef;
  const side = (end: number, next: number) => Math.min(r, end, next / 2);
  const area = (side(p.endLeftIn, p.spacingLeftIn) + side(p.endRightIn, p.spacingRightIn)) * (Math.min(r, p.faceNearIn) + Math.min(r, p.faceFarIn));
  const c = anchorConcrete(d), k = d.report, post = isPost(d.kind);
  // One anchor alone at these edges, then this bolt's own part of its cone. The 16 hef^(5/3) form is for headed bolts only.
  const b = breakoutTension(c, { hef, edgesX: [p.endLeftIn, p.endRightIn], edgesY: [p.faceNearIn, p.faceFarIn], spreadX: 0, spreadY: 0, count: 1 },
    post ? { kc: c.cracked ? k?.kCracked ?? 17 : k?.kUncracked ?? 1.4 * (k?.kCracked ?? 17), cac: k?.criticalEdgeIn ?? defaultCriticalEdgeIn(d.kind, p.embedIn) } : {});
  return { lb: (b.ncbg / b.anc) * area, hef, areaIn2: area };
}

/** ACI 318-19 17.6.5: bond of an adhesive anchor, nominal, on the concrete this bolt keeps, and of one alone and far from any edge. */
export function bondLb(d: Pick<SillAnchorDesign, "fcPsi" | "kind" | "lightweight" | "uncracked" | "report">, p: AnchorPlace, tauPsi: number, tauUncrackedPsi: number): { readonly lb: number; readonly aloneLb: number; readonly cnaIn: number; readonly areaIn2: number } {
  const g = { tau: tauPsi, tauUncracked: tauUncrackedPsi, da: p.diameterIn, hef: p.embedIn, edgesX: [p.endLeftIn, p.endRightIn] as const, edgesY: [p.faceNearIn, p.faceFarIn] as const, spreadX: 0, spreadY: 0, count: 1, cac: d.report?.criticalEdgeIn ?? defaultCriticalEdgeIn(d.kind, p.embedIn) };
  const b = bondStrength(anchorConcrete(d, "bond"), g), r = (v: number) => Math.min(v, b.cna);
  const across = r(p.faceNearIn) + r(p.faceFarIn), whole = (r(p.endLeftIn) + r(p.endRightIn)) * across;
  const mine = (Math.min(r(p.endLeftIn), p.spacingLeftIn / 2) + Math.min(r(p.endRightIn), p.spacingRightIn / 2)) * across;
  return { lb: whole > 0 ? (b.nag * mine) / whole : 0, aloneLb: b.nba, cnaIn: b.cna, areaIn2: mine };
}

/** ACI 318-19 17.7.2: breakout in shear toward an edge `ca1` away, nominal. `sides`: the concrete each side of the bolt along that edge. */
export function shearBreakoutLb(d: Mix, p: Pick<AnchorPlace, "diameterIn" | "embedIn" | "depthIn">, ca1In: number, sides: readonly [number, number], edges: readonly [number, number], parallel: boolean): number {
  const c = anchorConcrete(d), b = breakoutShear(c, { ca1: ca1In, ca2: edges, sPerp: 0, count: 1, ha: p.depthIn, da: p.diameterIn, hef: p.embedIn, parallel });
  const r = 1.5 * b.c1;
  return ((b.vcbg / b.avc) * (Math.min(r, sides[0]) + Math.min(r, sides[1])) * Math.min(r, p.depthIn));
}

/** What a report still has to state before a post-installed anchor can be designed by it (17.3.1, 17.5.3, 17.10.1). */
function qualificationOf(d: ConcreteAnchorDesign, kind: SillAnchorDesign["kind"]): { readonly status: "met" | "over" | "not_checked"; readonly why: string } {
  const r = d.report;
  if (!r) return { status: "not_checked", why: "State the product's evaluation report. Its category sets the reduction factors, and its strengths can't be calculated." };
  const wanted = kind === "adhesive" ? "ACI 355.4" : "ACI 355.2";
  if (r.standard && r.standard !== wanted) return { status: "over", why: `The report is to ${r.standard}. This kind of anchor is qualified to ${wanted}.` };
  if (r.expires && r.checkedOn && r.expires < r.checkedOn) return { status: "over", why: `The report ran out on ${r.expires}, before ${r.checkedOn}, when it was looked up.` };
  if (r.cracked === false && !d.uncracked) return { status: "over", why: "The report is for uncracked concrete alone, and nothing shows this concrete stays uncracked." };
  const missing = [
    ...(r.number ? [] : ["its number"]), ...(r.standard ? [] : [`its standard (${wanted})`]), ...(r.expires ? [] : ["the day it runs out"]), ...(r.checkedOn ? [] : ["the day it was looked up"]), ...(r.cracked === undefined ? ["whether it covers cracked concrete"] : []),
    ...(kind === "expansion" && !r.setBy ? ["whether torque or a driven sleeve sets it"] : []),
  ];
  return missing.length ? { status: "not_checked", why: `State in report: ${missing.join(", ")}.` } : { status: "met", why: `${r.name}, ${r.number ?? ""}, to ${wanted}, good to ${r.expires ?? ""}; looked up ${r.checkedOn ?? ""}. Its values are the engineer's reading of it.` };
}

export interface AnchorForces { readonly upliftLb: number; readonly alongLb: number; readonly acrossLb: number; /** The uplift that stays. Undefined: not stated. */ readonly sustainedLb: number | undefined; readonly combination: string }
interface Ways { readonly open: (key: string, label: string, clause: string, combination: string, why: string, demand?: number, unit?: AnchorItem["unit"]) => void; readonly upTo: (key: string, label: string, demand: number, capacity: number, unit: AnchorItem["unit"], clause: string, combination: string, why: string) => number }
const waysOf = (items: AnchorItem[]): Ways => ({
  open: (key, label, clause, combination, why, demand = 0, unit = "lb") => { items.push({ key, label, status: "not_checked", demand, capacity: null, unit, ratio: null, clause, combination, why }); },
  upTo: (key, label, demand, capacity, unit, clause, combination, why) => { const ratio = demand / capacity; items.push({ key, label, status: ratio <= 1 + 1e-9 ? "met" : "over", demand, capacity, unit, ratio, clause, combination, why }); return ratio; },
});

/** One anchor in concrete on factored loads: steel and concrete, tension and shear, and the two together. `plateThicknessIn` only for a sill bolt. */
export function checkConcreteAnchor(d: ConcreteAnchorDesign, p: AnchorPlace, load: AnchorForces): readonly AnchorItem[] {
  const items: AnchorItem[] = [], { open, upTo } = waysOf(items);
  const S = load, q = d.seismic, post = isPost(d.kind);
  const least = (key: string, label: string, needed: number, there: number, clause: string, why: string) => { items.push({ key, label, status: there >= needed - 1e-6 ? "met" : "over", demand: needed, capacity: there, unit: "in", ratio: null, clause, combination: "dimension", why }); };
  const nu = load.upliftLb, vAlong = load.alongLb, vAcross = load.acrossLb;
  const vu = Math.hypot(vAlong, vAcross);
  const threads = d.threadsPerIn ?? THREADS[String(p.diameterIn)];
  const ase = threads === undefined ? null : (Math.PI / 4) * (p.diameterIn - 0.9743 / threads) ** 2;
  const fu = anchorFuta(d.fuPsi, d.fyPsi);
  const cat = d.report === undefined ? null : PHI_POST_INSTALLED[Number(d.report.category) as 1 | 2 | 3];
  // Table 17.5.3(b): bars across the breakout add 0.05 to a cast-in anchor and 0.10 to a post-installed one. Pullout and bond don't gain by them.
  const phi = !post ? PHI_CONCRETE + (d.supplementary ? 0.05 : 0) : cat === null ? null : cat + (d.supplementary ? 0.1 : 0);
  const phiPull = post ? cat : PHI_CONCRETE;
  const phiShear = PHI_CONCRETE + (d.supplementary ? 0.05 : 0);
  // 17.10.5.4: concrete strengths in tension take 0.75 under earthquake tension.
  const quake = q?.tension ? SEISMIC_TENSION : 1, quakeWords = q?.tension ? " Times 0.75 for earthquake (17.10.5.4)." : "";
  if (post) { const r = qualificationOf(d, d.kind); items.push({ key: "report", label: "Post-installed anchor: evaluation report", status: r.status, demand: 0, capacity: null, unit: "1", ratio: null, clause: `${ACI}17.5.3, 17.6.3.2.1`, combination: S.combination, why: r.why }); }
  if (post && q && d.report && !d.report.seismic) open("report_seismic", "Post-installed anchor: qualified for earthquake", `${ACI}17.10.1`, S.combination, "The report stated isn't one for earthquake use.");

  let rt = 0, rv = 0, unknown = false;
  const tension = (key: string, label: string, cap: number, clause: string, why: string) => { rt = Math.max(rt, upTo(key, label, nu, cap, "lb", clause, S.combination, why)); };
  const shear = (key: string, label: string, demand: number, cap: number, clause: string, why: string) => { rv = Math.max(rv, upTo(key, label, demand, cap, "lb", clause, S.combination, why)); };
  const steelMissing = "State threadsPerIn: the threaded area of this size isn't listed here.";

  /** Bond, or why it can't be had: what the report or the installation leaves unsaid, or a depth outside the equation. */
  const bondOf = (quakeLoad: boolean): { readonly lb: number; readonly aloneLb: number; readonly how: string } | { readonly why: string; readonly clause: string } => {
    const clause = `${ACI}17.6.5`, r = d.report, bond = r?.bond, inst = d.installation;
    if (!r || !bond) return { clause, why: "State report.bond: the bond stress for this hole, temperature and concrete, from the product's report." };
    // Under earthquake loads the strength is the one from the simulated earthquake tests, never the plain one.
    const tau = quakeLoad ? r.seismicValues?.bondPsi : d.uncracked ? bond.uncrackedPsi : bond.crackedPsi;
    if (tau === undefined) return quakeLoad ? { clause: `${ACI}17.10.3`, why: "State report.seismicValues.bondPsi, from the simulated earthquake tests." } : { clause, why: "State report.bond.crackedPsi, or show the concrete stays uncracked." };
    if (p.embedIn < 4 * p.diameterIn - 1e-6 || p.embedIn > 20 * p.diameterIn + 1e-6) return { clause: `${ACI}17.3.3`, why: `It goes ${n2(p.embedIn)} in deep, outside the 4 to 20 diameters the bond equation covers.` };
    if (!inst) return { clause: `${ACI}17.2.2, 17.2.3`, why: "State installation: the concrete's age, which way it goes in, and who says so." };
    if (inst.concreteAgeDays < 21) return { clause: `${ACI}17.2.2`, why: `The concrete is ${n0(inst.concreteAgeDays)} days old. An adhesive anchor waits for 21.` };
    if (inst.direction !== "down" && !r.anyDirection) return { clause: `${ACI}17.2.3`, why: "It goes in sideways or overhead, and the report isn't said to cover that under a load that stays." };
    const b = bondLb(d, p, tau, bond.uncrackedPsi);
    return { lb: b.lb, aloneLb: b.aloneLb, how: `${n0(tau)} psi over ${n2(p.embedIn)} in, ${n0(b.areaIn2)} in2 of concrete reaching ${n2(b.cnaIn)} in (${bond.conditions}).` };
  };
  const adhesive = () => {
    const label = "Adhesive bond", b = bondOf(q?.tension === true);
    if ("why" in b) { unknown = true; open("tension_bond", label, b.clause, S.combination, b.why, nu); }
    else if (phiPull !== null) tension("tension_bond", label, quake * phiPull * b.lb, `${ACI}17.6.5`, `${b.how}${quakeWords}`);
    const kept = "Adhesive bond, load that stays";
    if (S.sustainedLb === undefined) { unknown = true; open("tension_sustained", kept, `${ACI}17.5.2.2`, S.combination, "State how much of the uplift stays on it, and 0 where none does."); }
    else if (S.sustainedLb > 0 && (phiPull === null || "why" in b)) { unknown = true; open("tension_sustained", kept, `${ACI}17.5.2.2`, S.combination, "Waits for its bond stress.", S.sustainedLb); }
    else if (S.sustainedLb > 0 && !("why" in b) && phiPull !== null) rt = Math.max(rt, upTo("tension_sustained", kept, S.sustainedLb, 0.55 * phiPull * b.aloneLb, "lb", `${ACI}17.5.2.2`, S.combination, "0.55 of one anchor's design bond strength."));
  };

  // -- tension
  const breakout = tensionBreakoutLb(d, p);
  if (nu > 0) {
    if (ase === null) { unknown = true; open("tension_steel", "Bolt steel in tension", `${ACI}17.6.1.2`, S.combination, steelMissing, nu); }
    else tension("tension_steel", "Bolt steel in tension", (d.ductile ? PHI_STEEL_TENSION : PHI_BRITTLE_TENSION) * ase * fu, `${ACI}17.6.1.2`, `Threaded area ${ase.toFixed(3)} in2 at ${n0(fu)} psi.`);
    if (!post && p.embedIn > HEF_LIMIT_IN) { unknown = true; open("tension_breakout", "Concrete breakout in tension", `${ACI}17.6.2`, S.combination, `The bolt goes ${n2(p.embedIn)} in deep. The equations stop at ${HEF_LIMIT_IN} in.`, nu); }
    else if (phi === null) { unknown = true; open("tension_breakout", "Concrete breakout in tension", `${ACI}17.6.2`, S.combination, "Waits for the anchor's category.", nu); }
    else tension("tension_breakout", "Concrete breakout in tension", quake * phi * breakout.lb, `${ACI}17.6.2`, `${n0(breakout.areaIn2)} in2 of concrete, effective depth ${n2(breakout.hef)} in.${quakeWords}`);
    const c = anchorConcrete(d);
    if (d.kind === "headed") {
      if (d.headAreaIn2 === undefined) { unknown = true; open("tension_pullout", "Pullout", `${ACI}17.6.3.2.2`, S.combination, "State headAreaIn2, the head's bearing area.", nu); }
      else {
        tension("tension_pullout", "Pullout", quake * PHI_CONCRETE * pulloutHeaded(c, d.headAreaIn2), `${ACI}17.6.3.2.2(a)`, `Head bearing on ${n2(d.headAreaIn2)} in2.${quakeWords}`);
        const ca1 = p.faceNearIn;
        if (p.embedIn > 2.5 * ca1) {
          const end = Math.min(p.endLeftIn, p.endRightIn), corner = sideFaceCorner(ca1, end);
          const gaps = [p.spacingLeftIn, p.spacingRightIn].filter(Number.isFinite), next = gaps.length ? Math.min(...gaps) : Infinity;
          const nsb = sideFaceBasic(c, ca1, d.headAreaIn2) * corner * Math.min(1, next / (6 * ca1));
          tension("tension_side_face", "Side-face blowout", quake * (phi ?? PHI_CONCRETE) * nsb, `${ACI}17.6.4`, `${n2(ca1)} in to the face.${next < 6 * ca1 ? " Shared with the next bolt." : ""}${quakeWords}`);
        }
      }
    } else if (d.kind === "hooked") {
      const eh = d.hookIn;
      if (eh === undefined) { unknown = true; open("tension_pullout", "Pullout", `${ACI}17.6.3.2.2`, S.combination, "State hookIn, the hook's inside length.", nu); }
      else if (eh < 3 * p.diameterIn - 1e-6) { unknown = true; open("tension_pullout", "Pullout", `${ACI}17.6.3.2.2(b)`, S.combination, `The hook is ${n2(eh)} in, under the 3 diameters the equation covers.`, nu); }
      else tension("tension_pullout", "Pullout", quake * PHI_CONCRETE * pulloutHooked(c, Math.min(eh, 4.5 * p.diameterIn), p.diameterIn), `${ACI}17.6.3.2.2(b)`, `Hook ${n2(Math.min(eh, 4.5 * p.diameterIn))} in counted.${quakeWords}`);
    } else if (d.kind === "adhesive") adhesive();
    else {
      const np = q?.tension ? d.report?.seismicValues?.pulloutLb : d.report?.pulloutLb;
      if (phiPull === null || np === undefined) { unknown = true; open("tension_pullout", "Pullout", `${ACI}${q?.tension ? "17.10.3" : "17.6.3.2.1"}`, S.combination, `State report.${q?.tension ? "seismicValues.pulloutLb, from the simulated earthquake tests" : "pulloutLb"}. It comes from tests and can't be calculated.`, nu); }
      else tension("tension_pullout", "Pullout", quake * phiPull * np, `${ACI}17.6.3.2.1`, `${n0(np)} lb in ${d.report?.name ?? "the report"}.${quakeWords}`);
    }
    if (q?.tension) {
      const w = q.tensionWay;
      if (!w) open("seismic_tension", "Earthquake tension: how it is limited", `${ACI}17.10.5.3`, S.combination, "State tensionWay: a ductile anchor, a yielding or a nonyielding attachment, or loads with overstrength.", nu);
      else if (w.way === "ductile_anchor") open("seismic_tension", "Earthquake tension: how it is limited", `${ACI}17.10.5.3(a)`, S.combination, `Stated as a ductile anchor (${w.source}). Its stretch length and its steel governing by 1.2 aren't checked here.`, nu);
      else items.push({ key: "seismic_tension", label: "Earthquake tension: how it is limited", status: "met", demand: nu, capacity: null, unit: "lb", ratio: null, clause: `${ACI}17.10.5.3`, combination: S.combination, why: `Stated by the engineer: ${w.way.replace(/_/g, " ")} (${w.source}). The load given is taken to be that one.` });
    }
  }

  // -- shear
  const excepted = q?.woodSill !== undefined;
  const exceptionFails: string[] = [];
  if (excepted) {
    if (p.diameterIn > 0.625) exceptionFails.push("the bolt is over 5/8 in");
    if (p.embedIn < 7) exceptionFails.push("it goes in less than 7 in");
    if (p.faceNearIn < 1.75) exceptionFails.push("it is under 1-3/4 in from the face");
    if (Math.min(p.endLeftIn, p.endRightIn) < 15 * p.diameterIn) exceptionFails.push("it is under 15 diameters from the concrete's end");
    if (Math.abs(p.plateThicknessIn - 1.5) > 0.01 && Math.abs(p.plateThicknessIn - 2.5) > 0.01) exceptionFails.push("the plate isn't a 2 in or 3 in nominal one");
  }
  const byNds = excepted && !exceptionFails.length;
  if (vu > 0) {
    if (ase === null) { unknown = true; open("shear_steel", "Bolt steel in shear", `${ACI}17.7.1.2`, S.combination, steelMissing, vu); }
    else {
      const tested = q?.shear ? d.report?.seismicValues?.steelShearLb : d.report?.steelShearLb, pad = d.groutPad ? 0.8 : 1;
      if (post && q?.shear && tested === undefined) { unknown = true; open("shear_steel", "Bolt steel in shear", `${ACI}17.10.3`, S.combination, "State report.seismicValues.steelShearLb, from the simulated earthquake tests.", vu); }
      else shear("shear_steel", "Bolt steel in shear", vu, (d.ductile ? PHI_STEEL_SHEAR : PHI_BRITTLE_SHEAR) * pad * (post && tested !== undefined ? Math.min(tested, 0.6 * ase * fu) : 0.6 * ase * fu), `${ACI}17.7.1.2(b)`, `${post && tested !== undefined ? "The report's strength, and no more than threads in the shear plane give." : "Threads in the shear plane."}${d.groutPad ? " Times 0.80 on a grout pad." : ""}`);
    }
    const half: readonly [number, number] = [Math.min(p.endLeftIn, p.spacingLeftIn / 2), Math.min(p.endRightIn, p.spacingRightIn / 2)];
    const ends: readonly [number, number] = [p.endLeftIn, p.endRightIn], faces: readonly [number, number] = [p.faceNearIn, p.faceFarIn];
    let alongRatio = 0;
    if (vAlong > 0) {
      if (byNds) items.push({ key: "shear_breakout_along", label: "Concrete breakout, shear along the wall", status: "met", demand: vAlong, capacity: null, unit: "lb", ratio: null, clause: "IBC 2021 1905.1.8 exception 1", combination: S.combination, why: `Need not be computed: every condition is met, and the bolt is held to the NDS below (${q.woodSill}).` });
      else {
        if (exceptionFails.length) items.push({ key: "wood_sill_exception", label: "Wood sill bolt exception", status: "over", demand: 0, capacity: null, unit: "1", ratio: null, clause: "IBC 2021 1905.1.8 exception 1", combination: S.combination, why: `Asked for and doesn't apply: ${exceptionFails.join(", ")}. The concrete is checked instead.` });
        const cap = phiShear * shearBreakoutLb(d, p, p.faceNearIn, half, ends, true);
        alongRatio = vAlong / cap;
        shear("shear_breakout_along", "Concrete breakout, shear along the wall", vAlong, cap, `${ACI}17.7.2.1(c)`, `Twice the strength toward the face ${n2(p.faceNearIn)} in away.`);
        const end = Math.min(...ends);
        if (Number.isFinite(end)) {
          const e = phiShear * shearBreakoutLb(d, p, end, faces, faces, false);
          alongRatio = Math.max(alongRatio, vAlong / e);
          shear("shear_breakout_end", "Concrete breakout, shear toward the wall's end", vAlong, e, `${ACI}17.7.2.1(a)`, `${n2(end)} in to the end.`);
        }
      }
    }
    if (vAcross > 0) {
      const cap = phiShear * shearBreakoutLb(d, p, p.faceNearIn, half, ends, false);
      shear("shear_breakout_across", "Concrete breakout, shear across the wall", vAcross, cap, `${ACI}17.7.2.1(a)`, `${n2(p.faceNearIn)} in to the face.`);
      if (alongRatio > 0) { const both = alongRatio + vAcross / cap; rv = Math.max(rv, both); upTo("shear_breakout_both", "Concrete breakout, shear both ways", both, 1, "1", `${ACI}17.7.2`, S.combination, "The two ratios added. The standard gives no rule for both at once, and adding them is the least favorable reading."); }
    }
    const pry = byNds ? vAcross : vu;
    if (pry > 0) {
      const bond = d.kind === "adhesive" ? bondOf(q?.shear === true) : null;
      if (bond && "why" in bond) { unknown = true; open("shear_pryout", "Concrete pryout", `${ACI}17.7.3`, S.combination, `It takes the lesser of breakout and bond. ${bond.why}`, pry); }
      else shear("shear_pryout", "Concrete pryout", pry, PHI_CONCRETE * pryoutFactor(p.embedIn) * Math.min(breakout.lb, bond?.lb ?? Infinity), `${ACI}17.7.3`, bond ? "From the lesser of the breakout and bond strengths in tension." : "From the breakout strength in tension.");
    }
    if (q?.shear && !byNds) {
      const w = q.shearWay;
      if (w) items.push({ key: "seismic_shear", label: "Earthquake shear: how it is limited", status: "met", demand: vu, capacity: null, unit: "lb", ratio: null, clause: `${ACI}17.10.6.3`, combination: S.combination, why: `Stated by the engineer: ${w.way.replace(/_/g, " ")} (${w.source}). The load given is taken to be that one.` });
      else open("seismic_shear", "Earthquake shear: how it is limited", `${ACI}17.10.6.3`, S.combination, "State shearWay, or the wood sill exception your building code gives.", vu);
    }
  }
  if (nu > 0 && vu > 0) {
    if (unknown) open("interaction", "Tension and shear together", `${ACI}17.8`, S.combination, "Waits for the items not checked.", 0, "1");
    else if (rt <= 0.2 || rv <= 0.2) items.push({ key: "interaction", label: "Tension and shear together", status: anchorInteraction(rt, rv) <= 1 ? "met" : "over", demand: Math.max(rt, rv), capacity: 1, unit: "1", ratio: anchorInteraction(rt, rv), clause: `${ACI}17.8.2`, combination: S.combination, why: `One of the two is a fifth or less (${n2(rt)} and ${n2(rv)}), so they need not be added.` });
    else upTo("interaction", "Tension and shear together", rt + rv, 1.2, "1", `${ACI}17.8.3`, S.combination, `${n2(rt)} in tension and ${n2(rv)} in shear, up to 1.2.`);
  }

  // -- dimensions
  const near = Math.min(p.spacingLeftIn, p.spacingRightIn), edge = Math.min(p.faceNearIn, p.faceFarIn, p.endLeftIn, p.endRightIn);
  if (!post) {
    if (Number.isFinite(near)) least("spacing", "Bolt spacing", 4 * p.diameterIn, near, `${ACI}17.9.2`, "Four diameters for a cast-in bolt that isn't torqued.");
    least("edge", "Concrete cover to the bolt", p.diameterIn > 0.625 ? 2 : 1.5, edge - p.diameterIn / 2, `${ACI}17.9.2, 20.5.1.3`, "Formed concrete exposed to earth or weather.");
  } else if (nu > 0 || vu > 0) postDimensions(d, p, near, edge, least, (key, label, clause, why) => { open(key, label, clause, "dimension", why, 0, "in"); });
  return items;
}

/** 17.3.4 and 17.9: how close and how deep an anchor put in later may be, by the standard unless its own report's tests say otherwise. */
function postDimensions(d: ConcreteAnchorDesign, p: AnchorPlace, near: number, edge: number, least: (key: string, label: string, needed: number, there: number, clause: string, why: string) => void, open: (key: string, label: string, clause: string, why: string) => void): void {
  const da = p.diameterIn, own = d.report?.least, k = d.kind;
  if (Number.isFinite(near)) least("spacing", "Bolt spacing", own?.spacingIn ?? (k === "screw" ? Math.max(0.6 * p.embedIn, 6 * da) : 6 * da), near, `${ACI}17.9.2`, own ? "The report's own least spacing." : "Unless the product's own tests allow less.");
  if (Number.isFinite(edge)) {
    if (d.aggregateIn === undefined) open("edge", "Anchor to the concrete's edge", `${ACI}17.9.2`, "State aggregateIn, the largest aggregate: the edge distance is at least twice it.");
    else {
      const cover = (da > 0.625 ? 2 : 1.5) + da / 2, table = (k === "expansion" ? (d.report?.setBy === "torque" ? 8 : 10) : 6) * da;
      least("edge", "Anchor to the concrete's edge", Math.max(cover, 2 * d.aggregateIn, own?.edgeIn ?? table), edge, `${ACI}17.9.2`, `The greatest of its cover, twice the aggregate and ${own ? "the report's own least" : `${n2(table)} in for this kind of anchor`}.`);
    }
  }
  if (own) least("thickness", "Concrete deep enough for the anchor", own.thicknessIn, p.depthIn, `${ACI}17.9.4`, "The report's own least thickness.");
  else if (k !== "adhesive") least("thickness", "Embedment against the concrete's depth", p.embedIn, Math.max((2 / 3) * p.depthIn, p.depthIn - 4), `${ACI}17.9.4`, "No deeper than two thirds of the concrete, or 4 in short of its far face, whichever is more.");
  if (k === "screw") {
    least("screw_depth", "Screw anchor embedment, least", Math.max(5 * da, 1.5), p.embedIn, `${ACI}17.3.4`, "Five diameters, and 1-1/2 in.");
    least("screw_depth_most", "Screw anchor embedment, most", p.embedIn, 10 * da, `${ACI}17.3.4`, "Ten diameters.");
  }
}

/** One bolt of a sill plate: its anchor on factored loads, then its plate and washer on service loads. `route`: how the plate is kept from bending across its grain. */
export function checkSillAnchor(d: SillAnchorDesign, p: AnchorPlace, loads: { readonly strength: SillLoads; readonly service: SillLoads }, washer: SillWasher | undefined, route?: PlateRoute): readonly AnchorItem[] {
  const S = loads.strength, A = loads.service, share = p.shareFt;
  const items: AnchorItem[] = [...checkConcreteAnchor(d, p, { upliftLb: S.upliftPlf * share, alongLb: S.alongPlf * share, acrossLb: S.acrossPlf * share, sustainedLb: S.sustainedPlf === undefined ? undefined : S.sustainedPlf * share, combination: S.combination })];
  const { open, upTo } = waysOf(items);

  const [ta, la, ca] = [A.upliftPlf, A.alongPlf, A.acrossPlf].map((w) => w * p.shareFt) as [number, number, number];
  const wood = d.plate, D = p.diameterIn;
  const cEnd = Math.min(1, p.plateEndIn / (7 * D));
  if (la > 0) {
    const { z, mode } = sillBoltLateralLb({ ...p, specificGravity: wood.specificGravity, fybPsi: wood.fybPsi }, false);
    if (cEnd < 0.5 - 1e-9) open("plate_shear_along", "Plate on the bolt, load along it", `${NDS}12.5.1`, A.combination, `The bolt is ${n2(p.plateEndIn)} in from the plate's end, under 3.5 diameters.`, la);
    else upTo("plate_shear_along", "Plate on the bolt, load along it", la, z * wood.cd * wood.cmLateral * wood.ct * cEnd, "lb", `${NDS}12.3.1`, A.combination, `Yield mode ${mode}, ${n0(z)} lb before factors.`);
  }
  if (ca > 0) {
    const { z, mode } = sillBoltLateralLb({ ...p, specificGravity: wood.specificGravity, fybPsi: wood.fybPsi }, true);
    if (p.plateSideIn < 4 * D - 1e-6) open("plate_shear_across", "Plate on the bolt, load across it", `${NDS}Table 12.5.1C`, A.combination, `The bolt is ${n2(p.plateSideIn)} in from the plate's side and a load across the grain needs 4 diameters, ${n2(4 * D)} in.`, ca);
    else upTo("plate_shear_across", "Plate on the bolt, load across it", ca, z * wood.cd * wood.cmLateral * wood.ct, "lb", `${NDS}12.3.1`, A.combination, `Yield mode ${mode}, ${n0(z)} lb before factors.`);
  }
  const whole = washer && { widthIn: washer.widthIn, lengthIn: washer.lengthIn, thicknessIn: washer.thicknessIn ?? 0, holeIn: washer.holeIn, slotIn: washer.slotIn, cutWasher: washer.cutWasher };
  for (const i of plateBearing({ plateWidthIn: p.plateWidthIn, plateEndIn: p.plateEndIn, washer: whole, fcPerpPsi: wood.fcPerpPsi, cm: wood.cmBearing, ct: wood.ct, source: wood.source, upliftLb: ta })) items.push({ ...i, combination: A.combination });
  const next = p.plateNextIn ?? (Math.min(p.spacingLeftIn, p.spacingRightIn) === Infinity ? Infinity : Math.max(...[p.spacingLeftIn, p.spacingRightIn].filter(Number.isFinite)));
  const last = p.plateEndIn < next / 2 || next === Infinity;
  for (const i of solePlateDetailing({ diameterIn: D, washer: whole, toEdgesIn: [p.plateSideIn, p.plateWidthIn - p.plateSideIn], spacingIn: next, plateEndIn: last ? p.plateEndIn : Infinity, upliftLb: ta }, route)) items.push({ ...i, combination: A.combination });
  return items;
}
