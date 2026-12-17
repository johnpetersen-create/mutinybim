import { z } from "zod";

/**
 * A simply supported, pretensioned precast member (a double tee, an inverted
 * tee girder, a rectangular or L beam), with or without a cast-in-place
 * composite topping, checked to ACI 318-19 with common precast practice.
 * Every method below is described in our own words; the clause numbers are
 * cited on each value and step by the calc point (`prestressed-calc.ts`).
 *
 * Sign and unit conventions inside this file: kip, inch, ksi; stresses are
 * positive in compression; eccentricity is positive below the centroid;
 * deflection is positive down, camber positive up.
 *
 * Method, in order:
 *
 * 1. Section. Gross precast properties are given (A, I, yb, h). Self weight
 *    is A × unit weight. A topping is transformed into precast concrete by
 *    the modular ratio of the two moduli and added on top (composite A, ybc,
 *    Ic by the parallel-axis theorem). Moduli are 57,000·√f'c psi
 *    (normalweight concrete).
 * 2. Prestress. The jacking stress is a ratio of fpu. Elastic shortening at
 *    release is solved exactly at midspan: the strand shortens with the
 *    concrete beside it, so ΔfES = (Eps/Eci)·fcgp, where fcgp is the concrete
 *    stress at the strand from the force left after that loss plus self
 *    weight on the gross section. A lump-sum long-term loss (% of jacking)
 *    gives the effective stress fse; it has to be at least the elastic
 *    shortening. Transfer length is 50 strand diameters; the force grows
 *    linearly over it.
 * 3. Transfer stresses (prestress after elastic shortening + self weight) at
 *    the transfer length (the end region) and along the span, against the
 *    end-region and interior limits.
 * 4. Service stresses with the effective prestress: self weight and topping
 *    on the precast section, superimposed dead and live on the composite
 *    section. The largest bottom tension sets the class (U, T or C);
 *    compression is checked at the top of the precast and of the topping for
 *    the sustained and the total load.
 * 5. Strength. fps from the bonded approximate expression (it needs fse ≥
 *    0.5 fpu), the compression block found layer by layer (topping, top
 *    flange, web) with 0.85 f'c of each layer's concrete, Mn by moments of
 *    those forces about the strand, φ from the net tensile strain with
 *    εty = 0.002. Checked against Mu at every station past the development
 *    length (single depressed strands peak away from midspan).
 * 6. Minimum flexural strength: φMn ≥ 1.2 Mcr at midspan, Mcr for a
 *    composite section taking the precast dead moment on the precast section
 *    first; waived when both φMn and φVc are at least twice the demand.
 * 7. Shear by the simplified expression at h/2 from the support, with the
 *    prestress reduced inside the transfer length for its applicability test.
 * 8. Camber and deflection on the gross (uncracked) sections: release camber
 *    from the strand eccentricity profile, long-term values with Martin's
 *    multipliers as the PCI Design Handbook tabulates them, and the immediate
 *    live-load deflection against span / limit.
 */

export const PRESTRESSED_MEMBER_CALC_ID = "struct.prestressed_member";
export const PRESTRESSED_MEMBER_CALC_VERSION = "1.0.0";

export const PRESTRESSED_MEMBER_TYPES = ["double_tee", "inverted_tee", "l_beam", "rectangular", "other"] as const;
export type PrestressedMemberType = (typeof PRESTRESSED_MEMBER_TYPES)[number];

/**
 * The calc-point input: plain numbers with the unit in the name. Flat on
 * purpose, so a live sheet block can carry the same inputs as its options.
 */
export const prestressedMemberInputSchema = z
  .object({
    /** The member mark on the drawings ("DT-1"), for the steps. */
    mark: z.string().max(80).optional(),
    member_type: z.enum(PRESTRESSED_MEMBER_TYPES).optional(),
    /** Design span, centre to centre of bearings. Used for release too. */
    span_ft: z.number().finite().positive().max(200),
    // Gross precast section. (Precast section catalogue: issue #1209; until it lands the properties are typed here.)
    area_in2: z.number().finite().positive().max(20_000),
    inertia_in4: z.number().finite().positive().max(50_000_000),
    /** Centroid height above the bottom of the precast section. */
    yb_in: z.number().finite().positive().max(200),
    /** Overall precast depth (no topping). */
    h_in: z.number().finite().positive().max(200),
    /** Width of the precast compression face (a double tee's flange width; an inverted tee's stem width). */
    top_width_in: z.number().finite().positive().max(400),
    /** Depth over which that width holds (flange thickness). Absent: the whole depth (a rectangle). */
    top_flange_in: z.number().finite().positive().max(200).optional(),
    /** Web width below the flange, summed over the webs (both stems of a double tee); also bw for shear. */
    web_width_in: z.number().finite().positive().max(400),
    /** Unit weight of the precast and topping concrete, for self weight. */
    unit_weight_pcf: z.number().finite().min(90).max(160).default(150),
    fci_psi: z.number().finite().min(2500).max(15000),
    fc_psi: z.number().finite().min(2500).max(15000),
    // Strand.
    strand_count: z.number().int().min(1).max(200),
    strand_area_in2: z.number().finite().positive().max(1).default(0.153),
    strand_diameter_in: z.number().finite().positive().max(1).default(0.5),
    fpu_ksi: z.number().finite().positive().max(300).default(270),
    /** fpy / fpu: 0.90 for low-relaxation strand. */
    fpy_ratio: z.number().finite().min(0.7).max(0.95).default(0.9),
    eps_ksi: z.number().finite().positive().max(40_000).default(28_500),
    /** Jacking stress as a share of fpu. */
    jacking_ratio: z.number().finite().positive().max(0.85).default(0.75),
    /** Strand centroid below the precast centroid at the member end (negative: above). */
    e_end_in: z.number().finite().min(-200).max(200),
    /** Strand centroid below the precast centroid at midspan. Equal to e_end_in: straight strands; else one depression point at midspan. */
    e_mid_in: z.number().finite().min(-200).max(200),
    /** Total long-term prestress loss as a percentage of the jacking stress (a lump sum; elastic shortening is computed and must not exceed it). */
    loss_percent: z.number().finite().positive().max(50),
    // Composite topping (absent or 0: no topping).
    topping_in: z.number().finite().min(0).max(24).default(0),
    topping_fc_psi: z.number().finite().min(2500).max(15000).optional(),
    /** Effective topping width. Absent: the precast top width. */
    topping_width_in: z.number().finite().positive().max(400).optional(),
    // Loads beyond self weight and topping, uniform over the span, service level.
    /** Superimposed dead load on the finished (composite) member. */
    superimposed_dead_plf: z.number().finite().min(0).max(100_000).default(0),
    live_plf: z.number().finite().min(0).max(100_000).default(0),
    /** Load factors for strength (a combination engine can feed them; ACI 5.3 / ASCE 7). */
    dead_factor: z.number().finite().min(0.9).max(2).default(1.2),
    live_factor: z.number().finite().min(0).max(2).default(1.6),
    /** Immediate live-load deflection limit as span / this. */
    live_deflection_limit: z.number().finite().min(120).max(2000).default(360),
  })
  .strict();
export type PrestressedMemberCalcInput = z.input<typeof prestressedMemberInputSchema>;
export type PrestressedMemberInput = z.output<typeof prestressedMemberInputSchema>;

export type CheckStatus = "pass" | "fail" | "warn";

/** One check: a demand against a capacity or a limit, in the same unit. */
export interface PrestressedCheck {
  readonly key: string;
  readonly label: string;
  readonly demand: number;
  readonly capacity: number;
  readonly unit: "psi" | "ksi" | "kip" | "kip.ft" | "in";
  /** demand ÷ capacity (absolute values). */
  readonly ratio: number;
  readonly status: CheckStatus;
  /** Where along the span, from the end, feet; null for a whole-member check. */
  readonly atFt: number | null;
  /** The ACI 318-19 clause or table. */
  readonly clause: string;
  /** What to do when it doesn't pass, in plain words. */
  readonly note?: string;
}

export interface PrestressedMemberResult {
  readonly section: {
    readonly ytIn: number;
    readonly sbIn3: number;
    readonly stIn3: number;
    readonly selfWeightPlf: number;
    readonly toppingWeightPlf: number;
    readonly eciKsi: number;
    readonly ecKsi: number;
    readonly composite: { readonly modularRatio: number; readonly areaIn2: number; readonly ybIn: number; readonly inertiaIn4: number; readonly sbIn3: number } | null;
  };
  readonly prestress: {
    readonly apsIn2: number;
    readonly fpjKsi: number;
    readonly elasticShorteningKsi: number;
    readonly fptKsi: number;
    readonly piKip: number;
    readonly fseKsi: number;
    readonly peKip: number;
    readonly transferLengthIn: number;
    readonly developmentLengthIn: number | null;
    readonly profile: "straight" | "single_depressed";
  };
  readonly transfer: { readonly endTopPsi: number; readonly endBottomPsi: number; readonly interiorTopMinPsi: number; readonly interiorBottomMaxPsi: number };
  readonly service: { readonly bottomMinPsi: number; readonly bottomMinAtFt: number; readonly serviceClass: "U" | "T" | "C"; readonly precastTopTotalPsi: number; readonly toppingTopTotalPsi: number | null };
  readonly strength: {
    readonly dpIn: number;
    readonly fpsKsi: number;
    readonly aIn: number;
    readonly cIn: number;
    readonly netTensileStrain: number;
    readonly phi: number;
    readonly phiMnKipFt: number;
    readonly muKipFt: number;
    readonly atFt: number;
    readonly midspanPhiMnKipFt: number;
    readonly midspanMuKipFt: number;
    readonly mcrKipFt: number;
    readonly blockBelowFace: boolean;
  } | null;
  readonly shear: { readonly atFt: number; readonly vuKip: number; readonly muKipFt: number; readonly dIn: number; readonly vcKip: number; readonly phiVcKip: number } | null;
  readonly deflection: {
    readonly prestressCamberIn: number;
    readonly selfWeightIn: number;
    readonly releaseNetIn: number;
    readonly erectionNetIn: number;
    readonly toppingIn: number;
    readonly superimposedIn: number;
    readonly finalNetIn: number;
    readonly liveIn: number;
    readonly liveLimitIn: number;
  };
  readonly factoredLoadPlf: number;
  readonly checks: readonly PrestressedCheck[];
}

export class PrestressedMemberInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrestressedMemberInputError";
  }
}

/** Modulus of normalweight concrete, ksi, from f'c in psi (ACI 318-19 19.2.2.1(b)). */
export const concreteModulusKsi = (fcPsi: number): number => (57_000 * Math.sqrt(fcPsi)) / 1000;

/** β1 of the equivalent rectangular stress block (ACI 318-19 Table 22.2.2.4.3), f'c in psi. */
export function beta1(fcPsi: number): number {
  if (fcPsi <= 4000) return 0.85;
  if (fcPsi >= 8000) return 0.65;
  return 0.85 - (0.05 * (fcPsi - 4000)) / 1000;
}

/** γp for the bonded approximate fps (ACI 318-19 Table 20.3.2.3.1), by fpy / fpu. */
export function gammaP(fpyRatio: number): number {
  if (fpyRatio >= 0.9) return 0.28;
  if (fpyRatio >= 0.85) return 0.4;
  return 0.55;
}

/** Long-time multipliers (Martin's method) as the PCI Design Handbook tabulates them, by whether the member gets a composite topping. */
export const LONG_TIME_MULTIPLIERS = {
  erection: { selfWeight: 1.85, prestress: 1.8 },
  final: {
    nonComposite: { selfWeight: 2.7, prestress: 2.45, superimposed: 3.0, topping: 0 },
    composite: { selfWeight: 2.4, prestress: 2.2, superimposed: 3.0, topping: 2.3 },
  },
} as const;

const statusOf = (demand: number, capacity: number): CheckStatus => (Math.abs(demand) <= Math.abs(capacity) * (1 + 1e-9) ? "pass" : "fail");
const ratioOf = (demand: number, capacity: number): number => (capacity === 0 ? Infinity : Math.abs(demand) / Math.abs(capacity));

/** The member checked. Throws `PrestressedMemberInputError` in plain words for an impossible member; a member that fails a check is a result, not a throw. */
export function prestressedMember(i: PrestressedMemberInput): PrestressedMemberResult {
  const h = i.h_in;
  const yb = i.yb_in;
  if (!(yb < h)) throw new PrestressedMemberInputError(`The centroid height yb (${yb} in) has to be less than the precast depth h (${h} in)`);
  const tf = i.top_flange_in ?? h;
  if (tf > h) throw new PrestressedMemberInputError(`The top flange (${tf} in) is deeper than the precast section (${h} in)`);
  if (i.web_width_in > i.top_width_in && tf < h) throw new PrestressedMemberInputError("The web width is wider than the top width; give the compression-face width as top_width_in");
  if (i.fci_psi > i.fc_psi) throw new PrestressedMemberInputError(`f'ci (${i.fci_psi} psi) is higher than f'c (${i.fc_psi} psi)`);
  const t = i.topping_in;
  const composite = t > 0;
  if (composite && i.topping_fc_psi === undefined) throw new PrestressedMemberInputError("A topping needs its strength: give topping_fc_psi");
  const L = i.span_ft * 12;
  const A = i.area_in2;
  const I = i.inertia_in4;
  const yt = h - yb;
  const Sb = I / yb;
  const St = I / yt;
  for (const [name, e] of [["e_end_in", i.e_end_in], ["e_mid_in", i.e_mid_in]] as const) {
    if (!(e < yb)) throw new PrestressedMemberInputError(`${name} (${e} in) puts the strand below the bottom of the section (yb = ${yb} in)`);
    if (!(e > -yt)) throw new PrestressedMemberInputError(`${name} (${e} in) puts the strand above the top of the section`);
  }
  const Eci = concreteModulusKsi(i.fci_psi);
  const Ec = concreteModulusKsi(i.fc_psi);
  const fct = i.topping_fc_psi ?? i.fc_psi;
  const Ect = concreteModulusKsi(fct);
  const bt = i.topping_width_in ?? i.top_width_in;

  const wSw = (A / 144) * i.unit_weight_pcf; // plf
  const wTop = composite ? (t / 12) * (bt / 12) * i.unit_weight_pcf : 0;
  const wSd = i.superimposed_dead_plf;
  const wL = i.live_plf;
  /** Moment of a uniform load w (plf) at x (in), kip·in. */
  const M = (wPlf: number, x: number) => ((wPlf / 12_000) * x * (L - x)) / 2;

  // Composite section, topping transformed into precast concrete.
  let comp: PrestressedMemberResult["section"]["composite"] = null;
  let ybc = yb;
  let Ic = I;
  let nt = 1;
  if (composite) {
    nt = Ect / Ec;
    const btr = nt * bt;
    const At = btr * t;
    const yTop = h + t / 2;
    const Ac = A + At;
    ybc = (A * yb + At * yTop) / Ac;
    Ic = I + A * (ybc - yb) ** 2 + (btr * t ** 3) / 12 + At * (yTop - ybc) ** 2;
    comp = { modularRatio: nt, areaIn2: Ac, ybIn: ybc, inertiaIn4: Ic, sbIn3: Ic / ybc };
  }
  const Sbc = Ic / ybc;

  // Prestress.
  const profile = i.e_end_in === i.e_mid_in ? "straight" : "single_depressed";
  const e = (x: number) => {
    const xx = Math.min(x, L - x);
    return i.e_end_in + (i.e_mid_in - i.e_end_in) * ((2 * xx) / L);
  };
  const Aps = i.strand_count * i.strand_area_in2;
  const fpu = i.fpu_ksi;
  const fpy = i.fpy_ratio * fpu;
  const fpj = i.jacking_ratio * fpu;
  const em = i.e_mid_in;
  const k = 1 / A + (em * em) / I;
  const ni = i.eps_ksi / Eci;
  const MgMid = M(wSw, L / 2);
  const es = Math.max(0, (ni * (Aps * fpj * k - (MgMid * em) / I)) / (1 + ni * Aps * k));
  const fpt = fpj - es;
  const Pi = Aps * fpt;
  const fse = fpj * (1 - i.loss_percent / 100);
  if (fse > fpt + 1e-9) throw new PrestressedMemberInputError(`The ${i.loss_percent}% lump-sum loss (${(fpj - fse).toFixed(1)} ksi) is less than the elastic shortening alone (${es.toFixed(1)} ksi); give a total loss of at least ${Math.ceil((es / fpj) * 1000) / 10}%`);
  const Pe = Aps * fse;
  const lt = 50 * i.strand_diameter_in;
  const force = (P: number, x: number) => P * Math.min(1, Math.min(x, L - x) / lt);

  // Stations: every L/40 over the first half (symmetric), plus the transfer length.
  const half = L / 2;
  const grid: number[] = [];
  for (let n = 1; n <= 20; n++) grid.push((n * L) / 40);

  const checks: PrestressedCheck[] = [];
  const ft = (x: number) => Math.round((x / 12) * 100) / 100;
  const push = (c: Omit<PrestressedCheck, "ratio" | "status"> & { readonly status?: CheckStatus }) => checks.push({ ...c, ratio: ratioOf(c.demand, c.capacity), status: c.status ?? statusOf(c.demand, c.capacity) });

  // Strand stress limits (Table 20.3.2.5.1).
  push({ key: "strand_jacking", label: "Strand stress at jacking", demand: fpj, capacity: Math.min(0.94 * fpy, 0.8 * fpu), unit: "ksi", atFt: null, clause: "Table 20.3.2.5.1" });
  push({ key: "strand_transfer", label: "Strand stress just after transfer", demand: fpt, capacity: Math.min(0.82 * fpy, 0.74 * fpu), unit: "ksi", atFt: null, clause: "Table 20.3.2.5.1" });

  // Transfer stresses (24.5.3): prestress after elastic shortening + self weight on the gross section.
  const atTransfer = (x: number) => {
    const P = force(Pi, x);
    return { top: (P / A - (P * e(x)) / St + M(wSw, x) / St) * 1000, bottom: (P / A + (P * e(x)) / Sb - M(wSw, x) / Sb) * 1000 };
  };
  const sqrtFci = Math.sqrt(i.fci_psi);
  const endX = Math.min(lt, half);
  const end = atTransfer(endX);
  let inTop = { v: Infinity, x: half };
  let inBot = { v: -Infinity, x: half };
  for (const x of grid) {
    if (x <= endX) continue;
    const s = atTransfer(x);
    if (s.top < inTop.v) inTop = { v: s.top, x };
    if (s.bottom > inBot.v) inBot = { v: s.bottom, x };
  }
  if (!Number.isFinite(inTop.v)) {
    const s = atTransfer(half);
    inTop = { v: s.top, x: half };
    inBot = { v: s.bottom, x: half };
  }
  const tensionNote = "Exceeds the limit without bonded reinforcement: add bonded reinforcement in the tension zone for the whole tensile force (24.5.3.2.1), or change the strand pattern";
  push({ key: "transfer_end_compression", label: "Transfer: bottom compression at the end region", demand: Math.max(end.bottom, end.top), capacity: 0.7 * i.fci_psi, unit: "psi", atFt: ft(endX), clause: "24.5.3.1, Table 24.5.3.1" });
  push({ key: "transfer_end_tension", label: "Transfer: top tension at the end region", demand: Math.max(0, -end.top), capacity: 6 * sqrtFci, unit: "psi", atFt: ft(endX), clause: "24.5.3.2, Table 24.5.3.2", status: -end.top <= 6 * sqrtFci ? "pass" : "warn", note: tensionNote });
  push({ key: "transfer_interior_compression", label: "Transfer: bottom compression along the span", demand: inBot.v, capacity: 0.6 * i.fci_psi, unit: "psi", atFt: ft(inBot.x), clause: "24.5.3.1, Table 24.5.3.1" });
  push({ key: "transfer_interior_tension", label: "Transfer: top tension along the span", demand: Math.max(0, -inTop.v), capacity: 3 * sqrtFci, unit: "psi", atFt: ft(inTop.x), clause: "24.5.3.2, Table 24.5.3.2", status: -inTop.v <= 3 * sqrtFci ? "pass" : "warn", note: tensionNote });

  // Service stresses (24.5.2, 24.5.4): effective prestress; topping + self weight on the precast; the rest on the composite section.
  const sqrtFc = Math.sqrt(i.fc_psi);
  let bot = { v: Infinity, x: half };
  let topTotal = -Infinity;
  let topSus = -Infinity;
  let tTotal = -Infinity;
  let tSus = -Infinity;
  for (const x of [endX, ...grid.filter((g) => g > endX)]) {
    const P = force(Pe, x);
    const Mnc = M(wSw + wTop, x);
    const Msd = M(wSd, x);
    const Ml = M(wL, x);
    const fb = (P / A + (P * e(x)) / Sb - Mnc / Sb - (Msd + Ml) / Sbc) * 1000;
    const base = P / A - (P * e(x)) / St + Mnc / St;
    const ftTot = (base + ((Msd + Ml) * (h - ybc)) / Ic) * 1000;
    const ftSus = (base + (Msd * (h - ybc)) / Ic) * 1000;
    if (fb < bot.v) bot = { v: fb, x };
    topTotal = Math.max(topTotal, ftTot);
    topSus = Math.max(topSus, ftSus);
    if (composite) {
      tTotal = Math.max(tTotal, (nt * (Msd + Ml) * (h + t - ybc)) / Ic * 1000);
      tSus = Math.max(tSus, (nt * Msd * (h + t - ybc)) / Ic * 1000);
    }
  }
  const tension = Math.max(0, -bot.v);
  const serviceClass: "U" | "T" | "C" = tension <= 7.5 * sqrtFc ? "U" : tension <= 12 * sqrtFc ? "T" : "C";
  push({
    key: "service_class",
    label: `Service: bottom tension, Class ${serviceClass}`,
    demand: tension,
    capacity: 7.5 * sqrtFc,
    unit: "psi",
    atFt: ft(bot.x),
    clause: "24.5.2.1, Table 24.5.2.1",
    status: serviceClass === "U" ? "pass" : "warn",
    note:
      serviceClass === "T"
        ? "Class T: deflection has to come from a cracked transformed section or a bilinear moment-deflection relation (24.2.3.9); this calc's deflections are gross-section values"
        : "Class C: crack control (24.3) and cracked-section deflection (24.2.3.9) apply; this calc checks neither",
  });
  push({ key: "service_precast_sustained", label: "Service: precast top compression, prestress + sustained load", demand: topSus, capacity: 0.45 * i.fc_psi, unit: "psi", atFt: null, clause: "24.5.4.1, Table 24.5.4.1(a)" });
  push({ key: "service_precast_total", label: "Service: precast top compression, prestress + all loads", demand: topTotal, capacity: 0.6 * i.fc_psi, unit: "psi", atFt: null, clause: "24.5.4.1, Table 24.5.4.1(b)" });
  if (composite) {
    push({ key: "service_topping_sustained", label: "Service: topping compression, sustained load", demand: tSus, capacity: 0.45 * fct, unit: "psi", atFt: null, clause: "24.5.4.1, Table 24.5.4.1(a)" });
    push({ key: "service_topping_total", label: "Service: topping compression, all loads", demand: tTotal, capacity: 0.6 * fct, unit: "psi", atFt: null, clause: "24.5.4.1, Table 24.5.4.1(b)" });
  }

  // Strength (20.3.2.3.1, 22.2, 21.2.2): needs fse ≥ 0.5 fpu.
  const H = h + t;
  const wu = i.dead_factor * (wSw + wTop + wSd) + i.live_factor * wL;
  const faceFc = composite ? fct : i.fc_psi;
  const faceWidth = composite ? bt : i.top_width_in;
  const b1 = beta1(faceFc);
  const gp = gammaP(i.fpy_ratio);
  const layers: { b: number; d: number; fc: number }[] = [
    ...(composite ? [{ b: bt, d: t, fc: fct }] : []),
    { b: i.top_width_in, d: tf, fc: i.fc_psi },
    ...(h - tf > 0 ? [{ b: i.web_width_in, d: h - tf, fc: i.fc_psi }] : []),
  ];
  const flexure = (x: number) => {
    const dp = H - (yb - e(x));
    const rho = Aps / (faceWidth * dp);
    const fps = fpu * (1 - (gp / b1) * rho * (fpu / (faceFc / 1000)));
    const T = Aps * fps;
    let rem = T;
    let top = 0;
    let Mn = 0;
    let a: number | null = null;
    for (const l of layers) {
      const cap = 0.85 * (l.fc / 1000) * l.b * l.d;
      if (rem <= cap) {
        const dd = rem / (0.85 * (l.fc / 1000) * l.b);
        Mn += rem * (dp - (top + dd / 2));
        a = top + dd;
        rem = 0;
        break;
      }
      Mn += cap * (dp - (top + l.d / 2));
      rem -= cap;
      top += l.d;
    }
    if (a === null) throw new PrestressedMemberInputError("The strand force is more than the whole section can resist in compression; check the strand count and the section");
    const c = a / b1;
    const et = (0.003 * (dp - c)) / c;
    const phi = et >= 0.005 ? 0.9 : et <= 0.002 ? 0.65 : 0.65 + (0.25 * (et - 0.002)) / 0.003;
    return { dp, fps, a, c, et, phi, Mn, phiMn: phi * Mn };
  };
  let strength: PrestressedMemberResult["strength"] = null;
  let shear: PrestressedMemberResult["shear"] = null;
  let developmentLength: number | null = null;
  const sqrtFcShear = Math.min(sqrtFc, 100);
  let phiVc: number | null = null;
  let vuShear = 0;
  // Shear at h/2 from the support (9.4.3.2), simplified Vc (Table 22.5.6.2).
  {
    const xv = Math.min(H / 2, half);
    const Vu = (wu / 1000) * (L / 2 - xv) / 12;
    const Mu = M(wu, xv);
    const dpv = H - (yb - e(xv));
    const d = Math.max(dpv, 0.8 * H);
    const fseX = fse * Math.min(1, xv / lt);
    vuShear = Vu;
    if (fseX < 0.4 * fpu) {
      push({ key: "shear_method", label: "Shear: the simplified method applies (Aps·fse ≥ 0.4 Aps·fpu at h/2)", demand: 0.4 * fpu, capacity: fseX, unit: "ksi", atFt: ft(xv), clause: "22.5.6.2", status: "fail", note: "The prestress at h/2 is too low for the simplified expression; use Vci / Vcw (22.5.6.3), which this calc does not compute yet" });
    } else {
      const ratio = Math.min(1, Mu > 0 ? (Vu * dpv) / Mu : 1);
      const bw = i.web_width_in;
      const vA = ((0.6 * sqrtFcShear + 700 * ratio) * bw * d) / 1000;
      const vB = ((0.6 * sqrtFcShear + 700) * bw * d) / 1000;
      const vC = (5 * sqrtFcShear * bw * d) / 1000;
      const vMin = (2 * sqrtFcShear * bw * d) / 1000;
      const Vc = Math.max(Math.min(vA, vB, vC), vMin);
      phiVc = 0.75 * Vc;
      shear = { atFt: xv / 12, vuKip: Vu, muKipFt: Mu / 12, dIn: d, vcKip: Vc, phiVcKip: phiVc };
      push({ key: "shear", label: "Shear: Vu ≤ φVc at h/2", demand: Vu, capacity: phiVc, unit: "kip", atFt: ft(xv), clause: "22.5.6.2, Table 22.5.6.2; 9.4.3.2; φ 21.2.1", note: "Vu is over φVc: shear reinforcement is needed, and this calc does not design it (Vs, 22.5.8)" });
      if (Vu > 0.5 * phiVc && Vu <= phiVc) {
        push({ key: "shear_minimum", label: "Shear: Vu over ½φVc, minimum shear reinforcement", demand: Vu, capacity: 0.5 * phiVc, unit: "kip", atFt: ft(xv), clause: "9.6.3.1, Table 9.6.3.1", status: "warn", note: "Provide minimum shear reinforcement (9.6.3) unless one of the Table 9.6.3.1 exceptions applies to this member" });
      }
    }
  }
  if (fse < 0.5 * fpu) {
    push({ key: "fps_method", label: "Strength: fse ≥ 0.5 fpu for the approximate fps", demand: 0.5 * fpu, capacity: fse, unit: "ksi", atFt: null, clause: "20.3.2.3.1", status: "fail", note: "The effective prestress is too low for the approximate fps; use strain compatibility (not in this calc yet)" });
  } else {
    const mid = flexure(half);
    developmentLength = (fse / 3) * i.strand_diameter_in + (mid.fps - fse) * i.strand_diameter_in;
    const stations = [...new Set([...grid.filter((x) => x >= developmentLength! && x <= half), ...(developmentLength < half ? [developmentLength] : [])])];
    let worst = { ratio: -Infinity, x: half, f: mid, mu: M(wu, half) };
    for (const x of stations) {
      const f = flexure(x);
      const mu = M(wu, x);
      const r = mu / f.phiMn;
      if (r > worst.ratio) worst = { ratio: r, x, f, mu };
    }
    const fr = (7.5 * sqrtFc) / 1000;
    const MncMid = M(wSw + wTop, half);
    const Mcr = Sbc * (fr + Pe / A + (Pe * em) / Sb) - MncMid * (Sbc / Sb - 1);
    const muMid = M(wu, half);
    strength = {
      dpIn: worst.f.dp,
      fpsKsi: worst.f.fps,
      aIn: worst.f.a,
      cIn: worst.f.c,
      netTensileStrain: worst.f.et,
      phi: worst.f.phi,
      phiMnKipFt: worst.f.phiMn / 12,
      muKipFt: worst.mu / 12,
      atFt: worst.x / 12,
      midspanPhiMnKipFt: mid.phiMn / 12,
      midspanMuKipFt: muMid / 12,
      mcrKipFt: Mcr / 12,
      blockBelowFace: worst.f.a > (layers[0]?.d ?? 0) + 1e-9,
    };
    push({ key: "flexure", label: "Strength: Mu ≤ φMn", demand: worst.mu / 12, capacity: worst.f.phiMn / 12, unit: "kip.ft", atFt: ft(worst.x), clause: "20.3.2.3.1; 22.2; φ 21.2.2", note: "φMn is short: add strand, deepen the section or raise f'c" });
    const doubled = mid.phiMn >= 2 * muMid && phiVc !== null && phiVc >= 2 * vuShear;
    push({
      key: "flexure_minimum",
      label: doubled ? "Strength: 1.2 Mcr waived, φMn and φVc at least twice the demand" : "Strength: φMn ≥ 1.2 Mcr at midspan",
      demand: (1.2 * Mcr) / 12,
      capacity: mid.phiMn / 12,
      unit: "kip.ft",
      atFt: ft(half),
      clause: doubled ? "9.6.2.2" : "9.6.2.1; fr 19.2.3.1",
      status: doubled || mid.phiMn >= 1.2 * Mcr ? "pass" : "fail",
      note: "φMn is under 1.2 Mcr: the member would fail soon after cracking; add strand or reinforcement",
    });
  }

  // Camber and deflection, gross sections (24.2.3.8 for Class U), multipliers per the PCI Handbook (Martin).
  const eEq = i.e_end_in + (2 / 3) * (i.e_mid_in - i.e_end_in);
  const camberP = (Pi * eEq * L * L) / (8 * Eci * I);
  const uniform = (wPlf: number, E: number, In: number) => (5 * (wPlf / 12_000) * L ** 4) / (384 * E * In);
  const dSw = uniform(wSw, Eci, I);
  const dTop = uniform(wTop, Ec, I);
  const dSd = uniform(wSd, Ec, Ic);
  const dL = uniform(wL, Ec, Ic);
  const m = composite ? LONG_TIME_MULTIPLIERS.final.composite : LONG_TIME_MULTIPLIERS.final.nonComposite;
  const deflection = {
    prestressCamberIn: camberP,
    selfWeightIn: dSw,
    releaseNetIn: camberP - dSw,
    erectionNetIn: LONG_TIME_MULTIPLIERS.erection.prestress * camberP - LONG_TIME_MULTIPLIERS.erection.selfWeight * dSw,
    toppingIn: dTop,
    superimposedIn: dSd,
    finalNetIn: m.prestress * camberP - m.selfWeight * dSw - m.topping * dTop - m.superimposed * dSd,
    liveIn: dL,
    liveLimitIn: L / i.live_deflection_limit,
  };
  push({ key: "live_deflection", label: `Live-load deflection ≤ span / ${i.live_deflection_limit}`, demand: dL, capacity: deflection.liveLimitIn, unit: "in", atFt: ft(half), clause: "24.2.2, Table 24.2.2", note: "The live-load deflection is over the limit: stiffen the member or shorten the span" });

  return {
    section: { ytIn: yt, sbIn3: Sb, stIn3: St, selfWeightPlf: wSw, toppingWeightPlf: wTop, eciKsi: Eci, ecKsi: Ec, composite: comp },
    prestress: { apsIn2: Aps, fpjKsi: fpj, elasticShorteningKsi: es, fptKsi: fpt, piKip: Pi, fseKsi: fse, peKip: Pe, transferLengthIn: lt, developmentLengthIn: developmentLength, profile },
    transfer: { endTopPsi: end.top, endBottomPsi: end.bottom, interiorTopMinPsi: inTop.v, interiorBottomMaxPsi: inBot.v },
    service: { bottomMinPsi: bot.v, bottomMinAtFt: bot.x / 12, serviceClass, precastTopTotalPsi: topTotal, toppingTopTotalPsi: composite ? tTotal : null },
    strength,
    shear,
    deflection,
    factoredLoadPlf: wu,
    checks,
  };
}
