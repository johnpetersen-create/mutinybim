// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue, type Check } from "../aci-concrete";
import {
  anchorFuta, anchorInteraction, bondStrength, breakoutShear, breakoutTension, eccentricityFactor, effectiveEmbedment, HEF_LIMIT_IN, PHI_BRITTLE_SHEAR, PHI_BRITTLE_TENSION, PHI_CONCRETE, PHI_POST_INSTALLED, PHI_STEEL_SHEAR, PHI_STEEL_TENSION, pryoutFactor, pulloutHeaded, pulloutHooked, SEISMIC_TENSION, sideFaceBasic, sideFaceCorner, type AnchorConcrete,
} from "../aci-anchors";
import { measure, say, type Words } from "../calc-words";
import { methodCite, type PadMethodId } from "../pad-assembly-basis";
import { refusedOutput } from "../wood-connection/connection-calc";

/**
 * `struct.wood_anchorage`: the anchors under wood framing, by ACI 318-19
 * Chapter 17: sill bolts, a hold-down's rod, a post base.
 *
 * It uses the equations, and the record of what each was read in, that
 * `struct.pad_footing_assembly` has. One rule is added, a shear along an edge
 * (17.7.2.1(c)): secondary sources only. A mode that needs something nobody
 * stated is named and the result is incomplete: a hooked bolt without its
 * hook, an anchor installed after the pour without the values its evaluation
 * report gives, an earthquake load in SDC C to F without the way 17.10 is met.
 *
 * Nothing here knows a product. Every value of a post-installed anchor is the
 * engineer's, from the report they name.
 *
 * Loads are strength level. An ASD load is never turned into one.
 */

export const WOOD_ANCHORAGE_CALC_ID = "struct.wood_anchorage";
/** The editions the anchor rules are implemented for. */
export const WOOD_ANCHORAGE_RULES = [{ family: "aci318" as const, edition: "2019", rule: WOOD_ANCHORAGE_CALC_ID }];

const needed = (what: string) => ({ error: `State ${what}` });
const inches = (what: string, max: number) => z.number(needed(`${what}, in inches`)).finite().positive().max(max);
const words = (what: string) => z.string(needed(what)).trim().min(3).max(300);
const both = (what: string) => z.tuple([inches(`the distance from the outermost anchor to each ${what} edge of the concrete`, 1_200), inches(`the distance to the other ${what} edge`, 1_200)]).readonly();
const line = z.strictObject({ count: z.number().int().min(1).max(200), spacing_in: inches("the spacing between anchors", 240).optional() });
const force = z.number().finite().min(0).max(1_000_000).default(0);

/** What the evaluation report of an anchor installed after the pour says, for the concrete stated here. */
const qualification = z.strictObject({
  product: words("the product"),
  report: z.strictObject({ id: words("the evaluation report's number"), date: words("the evaluation report's date"), standard: z.enum(["ACI 355.2", "ACI 355.4"], needed("the qualification standard: ACI 355.2, or ACI 355.4 for adhesive anchors")) }, needed("report: { id, date, standard }")),
  mechanism: z.enum(["expansion", "undercut", "screw", "adhesive"], needed("how it holds: expansion, undercut, screw or adhesive")),
  category: z.union([z.literal(1), z.literal(2), z.literal(3)], needed("the anchor's category in the report: 1, 2 or 3")),
  cracked_qualified: z.boolean(needed("whether the report qualifies it for cracked concrete")),
  /** The report's effectiveness factor for the concrete stated here, cracked or uncracked. No factor for uncracked concrete is added. */
  k: z.number(needed("the report's k for this concrete")).finite().min(7).max(30),
  critical_edge_in: inches("the report's critical edge distance cac", 240),
  /** Np for this concrete's strength and condition. */
  pullout: z.union([z.literal("does_not_govern"), z.strictObject({ np_lb: z.number().finite().positive().max(1_000_000) })]).optional(),
  /** Adhesive anchors, for the temperature and moisture stated in the source. */
  bond: z.strictObject({ tau_psi: z.number(needed("the bond stress for this concrete")).finite().positive().max(5_000), tau_uncracked_psi: z.number(needed("the bond stress in uncracked concrete")).finite().positive().max(5_000) }).optional(),
  /** Vsa of one anchor, where the report gives one. */
  steel_shear_lb: z.number().finite().positive().max(1_000_000).optional(),
  load_bearing_length_in: inches("the length that bears in shear, le", 60),
  least: z.strictObject({ spacing_in: inches("the report's least spacing", 60), edge_in: inches("the report's least edge distance", 60), thickness_in: inches("the report's least concrete thickness", 240) }, needed("least: { spacing_in, edge_in, thickness_in } from the report")),
  /** From the simulated seismic tests. Needed in SDC C to F. */
  seismic: z.strictObject({ steel_shear_lb: z.number(needed("Vsa from the seismic tests")).finite().positive().max(1_000_000), np_lb: z.number().finite().positive().max(1_000_000).optional(), tau_psi: z.number().finite().positive().max(5_000).optional() }).optional(),
  source: words("where the report's values were read"),
});
const delivered = z.strictObject({ by: z.literal("attachment"), attachment: z.enum(["yields", "does_not_yield"], needed("whether the attachment yields first")), most_lb: z.number(needed("the most the attachment can deliver to the group, in pounds")).finite().positive().max(1_000_000), source: words("where the most the attachment can deliver comes from") });
const overstrength = z.strictObject({ by: z.literal("overstrength"), omega_o: z.number(needed("the overstrength factor")).finite().min(1).max(4), source: words("the source of the overstrength factor") });
const ductileSteel = z.strictObject({
  by: z.literal("ductile_steel"),
  stretch_length_in: inches("the length of rod free to stretch", 240),
  held_against_buckling: z.boolean(needed("whether the rod is protected against buckling when the load reverses")),
  threaded_full_length: z.boolean(needed("whether the rod is threaded over its whole length")),
  source: words("where the rod's stretch length comes from"),
});
const offMiddle = z.number().finite().min(-240).max(240).default(0);

export const anchorageShape = {
  concrete: z.strictObject({
    fc_psi: z.number(needed("the concrete's f'c")).finite().min(2_500).max(10_000),
    /** Lightweight factor, 1.0 for normal weight. */
    lambda: z.number(needed("lambda: 1.0 for normal weight concrete")).finite().min(0.6).max(1),
    cracked: z.boolean(needed("whether the concrete at the anchors is taken as cracked")),
    /** Its depth along the anchor. */
    thickness_in: inches("the concrete's depth along the anchor", 240),
    /** `along` is the wall's length for a sill, `across` its width. */
    edges_in: z.strictObject({ along: both("along"), across: both("across") }, needed("edges_in: { along: [a, b], across: [a, b] }, from the outermost anchors")),
    cover_in: inches("the specified cover", 12), aggregate_in: inches("the largest aggregate size", 3),
    source: words("the source of the concrete's properties"),
  }),
  anchors: z.strictObject({
    type: z.enum(["cast_in_headed", "cast_in_hooked", "post_installed"], needed("the anchor type: cast_in_headed, cast_in_hooked or post_installed")),
    diameter_in: inches("the anchor's diameter", 4), embedment_in: inches("the effective embedment hef", 120),
    /** Of one anchor: the tensile stress area and, for a head or nut, the bearing area Abrg. */
    stress_area_in2: inches("the tensile stress area, in square inches", 12), bearing_area_in2: inches("the head's bearing area", 100).optional(),
    /** A hooked bolt: from the inside of its shaft to the outer tip of the hook, eh. */
    hook_in: inches("the hook's length eh", 24).optional(),
    /** An anchor installed after the pour. */
    qualification: qualification.optional(),
    fya_psi: z.number(needed("the anchor steel's fya")).finite().min(20_000).max(150_000), futa_psi: z.number(needed("the anchor steel's futa")).finite().min(40_000).max(200_000),
    ductile: z.boolean(needed("whether the steel is a ductile element (ACI 318 2.3)")), torqued: z.boolean(needed("whether the anchors are torqued")),
    along: line.default({ count: 1 }), across: line.default({ count: 1 }),
    /** How many take shear: fewer than all where the holes are oversized. */
    in_shear: z.number(needed("how many of the anchors take shear")).int().min(1).max(200),
    grout_pad: z.boolean().default(false),
    source: words("the source of the anchors' properties"),
  }),
  /** Seismic Design Category, with its source. */
  seismic: z.strictObject({
    sdc: z.enum(["A", "B", "C", "D", "E", "F"]), source: words("the source of the Seismic Design Category"),
    /** In SDC C to F: how each of tension and shear meets 17.10. */
    tension: z.discriminatedUnion("by", [ductileSteel, delivered, overstrength]).optional(),
    shear: z.discriminatedUnion("by", [delivered, overstrength]).optional(),
    /** Why the concrete stays uncracked in an earthquake. It is taken as cracked otherwise. */
    uncracked_shown: words("why the concrete stays uncracked in an earthquake").optional(),
  }, needed("seismic: { sdc, source }")),
  /** Whether every load acts at the middle of the anchors. When it doesn't, each demand says how far off it is. */
  concentric: z.boolean(needed("whether the load acts at the middle of the anchor group")),
};
export const anchorDemandSchema = z.strictObject({
  name: z.string().trim().min(1).max(120), kind: z.enum(["gravity", "wind", "seismic"], needed("the kind of load: gravity, wind or seismic")),
  tension_lb: force, along_lb: force, across_lb: force, source: words("where the load comes from"),
  /** Distances from the middle of the anchors, in inches. A shear is off to its side: `shear_along` lies across. */
  off_center: z.strictObject({ tension_along_in: offMiddle, tension_across_in: offMiddle, shear_along_in: offMiddle, shear_across_in: offMiddle }).optional(),
  /** The part of each load that is the earthquake's own. */
  earthquake: z.strictObject({ tension_lb: force, along_lb: force, across_lb: force }).optional(),
  /** The part of the tension that is always there. Needed for adhesive anchors. */
  sustained_lb: z.number().finite().min(0).max(1_000_000).optional(),
});
export type AnchorDemand = z.output<typeof anchorDemandSchema>;

export const woodAnchorageInputSchema = z.strictObject({
  mark: z.string().trim().min(1).max(80).optional(),
  aci: z.strictObject({ edition: z.string().trim().min(1).max(20), source_reference: words("the source of the ACI 318 Code of Record") }, needed("aci: the ACI 318 edition and source of the project's Code of Record")),
  ...anchorageShape,
  load_level: z.literal("strength", { error: "ACI 318 anchors are designed for strength-level loads (load_level: \"strength\"). An ASD load is not converted" }),
  /** On the whole group. */
  demands: z.array(anchorDemandSchema).min(1, "Give the anchors a load").max(60),
}).superRefine((v, ctx) => {
  const bad = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  for (const k of ["along", "across"] as const) if (v.anchors[k].count > 1 && v.anchors[k].spacing_in === undefined) bad(["anchors", k, "spacing_in"], "State the spacing between anchors");
  if (v.anchors.in_shear > v.anchors.along.count * v.anchors.across.count) bad(["anchors", "in_shear"], "More anchors take shear than there are");
  if (v.anchors.type === "cast_in_headed" && v.anchors.bearing_area_in2 === undefined) bad(["anchors", "bearing_area_in2"], "State the bearing area of the anchor's head or nut");
  const a = v.anchors;
  if (a.hook_in !== undefined && a.type !== "cast_in_hooked") bad(["anchors", "hook_in"], "Only a hooked bolt has a hook");
  if (a.hook_in !== undefined && (a.hook_in < 3 * a.diameter_in - 1e-9 || a.hook_in > 4.5 * a.diameter_in + 1e-9)) bad(["anchors", "hook_in"], "The pullout equation is for a hook 3 to 4.5 diameters long");
  const q = a.qualification;
  if (q && a.type !== "post_installed") bad(["anchors", "qualification"], "Only an anchor installed after the pour has an evaluation report here");
  if (q && (q.mechanism === "adhesive") !== (q.report.standard === "ACI 355.4")) bad(["anchors", "qualification", "report"], "Adhesive anchors are qualified by ACI 355.4 and the others by ACI 355.2");
  if (q && q.mechanism === "adhesive" && !q.bond) bad(["anchors", "qualification", "bond"], "State the report's bond stresses");
  if (q && q.mechanism !== "adhesive" && !q.pullout) bad(["anchors", "qualification", "pullout"], "State the report's pullout strength, or that it does not govern: it is never worked out (17.6.3.2.1)");
  v.demands.forEach((d, k) => { if (d.earthquake && (d.earthquake.tension_lb > d.tension_lb + 1 || d.earthquake.along_lb > d.along_lb + 1 || d.earthquake.across_lb > d.across_lb + 1)) ctx.addIssue({ code: "custom", path: ["demands", k, "earthquake"], message: "The earthquake's part is more than the whole load. Give its size within the total" }); });
  if (v.anchors.embedment_in >= v.concrete.thickness_in) bad(["anchors", "embedment_in"], "The embedment is as deep as the concrete");
  if (v.demands.every((d) => d.tension_lb + d.along_lb + d.across_lb === 0)) bad(["demands"], "Give the anchors a load");
});
export type WoodAnchorageInput = z.input<typeof woodAnchorageInputSchema>;
export type WoodAnchorageParsed = z.output<typeof woodAnchorageInputSchema>;

export interface WoodAnchorageResult {
  readonly status: "passes" | "fails" | "incomplete";
  /** Each load's checks: the worst of each kind over the loads. */
  readonly checks: readonly (Check & { readonly wordsMetric: string })[];
  /** Modes that apply and are not checked, named. */
  readonly open: readonly string[];
  readonly worst: { readonly label: string; readonly utilisation: number } | null;
}

interface Axis { readonly count: number; readonly spacing: number; readonly edges: readonly [number, number] }
/** Anchors at or past `critical` apart don't share concrete (17.5.1.3): one of them, at the nearer edge, with its own share. */
function grouped(a: Axis, critical: number): { readonly count: number; readonly spread: number; readonly edges: readonly [number, number]; readonly share: number } {
  const whole = (a.count - 1) * a.spacing;
  if (a.count === 1 || a.spacing < critical) return { count: a.count, spread: whole, edges: a.edges, share: 1 };
  const near = Math.min(...a.edges);
  return { count: 1, spread: 0, edges: [near, Math.max(...a.edges, a.spacing)], share: 1 / a.count };
}

/** Each line of anchors' share of a pull `e` off the middle, along one axis; the lines are evenly spaced. */
const lineShares = (a: Axis, e: number): readonly number[] => {
  const at = Array.from({ length: a.count }, (_, k) => (k - (a.count - 1) / 2) * a.spacing);
  const sum = at.reduce((t, x) => t + x * x, 0);
  return at.map((x) => 1 / a.count + (sum ? (e * x) / sum : 0));
};

/** Pure: every applicable mode for every load, and the ones that can't be checked here. */
export function woodAnchorage(i: WoodAnchorageParsed): WoodAnchorageResult {
  const { concrete: k, anchors: a } = i;
  const c: AnchorConcrete = { fcPsi: k.fc_psi, lambda: k.lambda, cracked: k.cracked };
  const along: Axis = { count: a.along.count, spacing: a.along.spacing_in ?? 0, edges: k.edges_in.along };
  const across: Axis = { count: a.across.count, spacing: a.across.spacing_in ?? 0, edges: k.edges_in.across };
  const n = along.count * across.count;
  const hef = a.embedment_in;
  const da = a.diameter_in;
  const futa = anchorFuta(a.futa_psi, a.fya_psi);
  const pulls = i.demands.some((d) => d.tension_lb > 0);
  const q = a.type === "post_installed" ? a.qualification : undefined;
  const resistsQuakes = !["A", "B"].includes(i.seismic.sdc);

  const open: string[] = [];
  const say17 = (m: string) => { if (!open.includes(m)) open.push(m); };
  const cast = a.type !== "post_installed";
  if (!cast && !q) open.push(`Concrete breakout, pullout and splitting of an anchor installed after the pour: they rest on the product's own evaluation report (ACI 318-19 17.6 and 17.7), which this calc does not read. State the report and its values (qualification).`);
  if (q && k.cracked && !q.cracked_qualified) open.push(`Cracked concrete: report ${q.report.id} does not qualify ${q.product} for it.`);
  if (q && resistsQuakes && !q.seismic) open.push(`Seismic qualification of ${q.product}: in Seismic Design Category ${i.seismic.sdc} its values come from simulated seismic tests (17.10.3). State them (qualification.seismic).`);
  if (hef > HEF_LIMIT_IN) open.push(`Concrete breakout with an embedment over ${HEF_LIMIT_IN} in.: past the limit of the equation used (17.6.2.2.3).`);
  const breaks = (cast || !!q) && hef <= HEF_LIMIT_IN;
  if (pulls && a.type === "cast_in_hooked" && a.hook_in === undefined) open.push("Pullout of a hooked bolt (17.6.3.2.2(b)): state the hook's length (hook_in).");
  if (n > 1 && !i.concentric) for (const d of i.demands) if (!d.off_center) say17(`A load off the middle of the anchors: say how far ${d.name} is (off_center) (17.6.2.3, 17.7.2.3).`);
  // 17.5.3: steel by its ductility; concrete in tension by the category of a post-installed anchor.
  const [phiSteelT, phiSteelV] = a.ductile ? [PHI_STEEL_TENSION, PHI_STEEL_SHEAR] : [PHI_BRITTLE_TENSION, PHI_BRITTLE_SHEAR];
  const phiT = q ? PHI_POST_INSTALLED[q.category] : PHI_CONCRETE;
  const steelMethods = (m: PadMethodId): PadMethodId[] => (a.ductile ? [m] : [m, "aci17_steel_brittle"]);

  const lb = (v: number) => measure(v, "lb", 0);
  const inch = (v: number) => measure(v, "in", 2);
  const best = new Map<string, Check & { wordsMetric: string }>();
  const add = (key: string, label: string, demand: number, limit: number, methods: readonly PadMethodId[], load: string, how: (w: Words) => string) => {
    const utilisation = demand / limit;
    const had = best.get(key);
    if (had && had.utilisation >= utilisation) return;
    best.set(key, { key, label, utilisation, cite: methods.map((m) => methodCite(m)), ...say((w) => `${w`${lb(demand)} lb vs ${lb(limit)} lb`} (${load}): ${how(w)}`) });
  };

  // Tension, concrete: one group, or one anchor where they stand clear of each other.
  const spreadMax = Math.max(along.count > 1 && along.spacing < 3 * hef ? (along.count - 1) * along.spacing : 0, across.count > 1 && across.spacing < 3 * hef ? (across.count - 1) * across.spacing : 0);
  const ga = grouped(along, 3 * hef);
  const gb = grouped(across, 3 * hef);
  const hefUsed = effectiveEmbedment(hef, [...ga.edges, ...gb.edges], spreadMax);
  const ncb = breakoutTension(c, { hef: hefUsed, edgesX: ga.edges, edgesY: gb.edges, spreadX: ga.spread, spreadY: gb.spread, count: ga.count * gb.count }, q ? { kc: q.k, cac: q.critical_edge_in } : {});
  const breakoutBy: PadMethodId[] = [...(q ? ["aci17_post_installed" as const] : ["aci17_breakout_tension" as const]), ...(hefUsed < hef ? ["aci17_three_edges" as const] : [])];
  const groupWords = (count: number) => (count === 1 ? "one anchor" : `${count} anchors together`);

  for (const given of i.demands) {
    const off = given.off_center ?? { tension_along_in: 0, tension_across_in: 0, shear_along_in: 0, shear_across_in: 0 };
    // 17.10 applies where the earthquake's own part is over a fifth of the load.
    const quake = given.kind === "seismic" && resistsQuakes;
    const part = given.earthquake;
    if (quake && !part) say17(`Seismic design of the anchors in Seismic Design Category ${i.seismic.sdc} (17.10): state the earthquake's own part of ${given.name} (earthquake). The numbers below leave 17.10 out.`);
    const totalV = Math.hypot(given.along_lb, given.across_lb);
    const quakeT = quake && !!part && part.tension_lb > 0.2 * given.tension_lb;
    const quakeV = quake && !!part && Math.hypot(part.along_lb, part.across_lb) > 0.2 * totalV;
    const [byT, byV] = [quakeT ? i.seismic.tension : undefined, quakeV ? i.seismic.shear : undefined];
    if (quakeT && !byT) say17(`Tension in an earthquake in Seismic Design Category ${i.seismic.sdc}: say how the anchors meet 17.10.5.3 (seismic.tension: ductile_steel, attachment or overstrength).`);
    if (quakeV && !byV) say17(`Shear in an earthquake in Seismic Design Category ${i.seismic.sdc}: say how the anchors meet 17.10.6.3 (seismic.shear: attachment or overstrength).`);
    if (quakeT && !k.cracked && !i.seismic.uncracked_shown) say17("Uncracked concrete in an earthquake: 17.10.5.4 takes it as cracked unless it is shown to stay uncracked (seismic.uncracked_shown).");
    const d = {
      ...given,
      tension_lb: byT?.by === "attachment" ? byT.most_lb : byT?.by === "overstrength" && part ? given.tension_lb + (byT.omega_o - 1) * part.tension_lb : given.tension_lb,
      ...(byV?.by === "attachment" && totalV > 0 ? { along_lb: (given.along_lb * byV.most_lb) / totalV, across_lb: (given.across_lb * byV.most_lb) / totalV }
        : byV?.by === "overstrength" && part ? { along_lb: given.along_lb + (byV.omega_o - 1) * part.along_lb, across_lb: given.across_lb + (byV.omega_o - 1) * part.across_lb } : {}),
    };
    const down = quakeT ? SEISMIC_TENSION : 1;
    const quakeWords = quakeT ? ", x 0.75 for the earthquake" : "";
    const tensionBy = (m: readonly PadMethodId[]): readonly PadMethodId[] => (quakeT ? [...m, "aci17_seismic_tension"] : m);
    const shearBy = (m: readonly PadMethodId[]): readonly PadMethodId[] => (quakeV ? [...m, "aci17_seismic_shear"] : m);
    // A pull off the middle: the most loaded line on each axis, and the most loaded anchor.
    const [ea, eb] = [off.tension_along_in, off.tension_across_in];
    const [la, lb2] = [lineShares(along, ea), lineShares(across, eb)];
    const [topA, topB] = [Math.max(...la), Math.max(...lb2)];
    const [lowA, lowB] = [Math.min(...la), Math.min(...lb2)];
    const most = topA / across.count + topB / along.count - 1 / n;
    if (d.tension_lb > 0) {
      if ((ea && along.count === 1) || (eb && across.count === 1)) say17(`${d.name} pulls ${fmt(Math.abs(along.count === 1 && ea ? ea : eb))} in. to the side of a single line of anchors: nothing here holds that moment. Design the plate and its bearing on the concrete.`);
      else if (lowA / across.count + lowB / along.count - 1 / n < -1e-9) say17(`${d.name} is so far off the middle that some anchors aren't pulled at all: the plate bears on the concrete, and the tension in each anchor has to come from an analysis of the plate.`);
    }
    const nShare = ga.share < 1 && gb.share < 1 ? most : ga.share < 1 ? topA : gb.share < 1 ? topB : 1;
    const psiEc = (over: number) => (ga.share === 1 && ea ? eccentricityFactor(ea, over) : 1) * (gb.share === 1 && eb ? eccentricityFactor(eb, over) : 1);
    let t = 0;
    let v = 0;
    if (d.tension_lb > 0) {
      const each = d.tension_lb * most;
      const steel = phiSteelT * a.stress_area_in2 * futa;
      t = Math.max(t, each / steel);
      add("steel_tension", "Anchor steel in tension", each, steel, tensionBy(steelMethods("aci17_steel_tension")), d.name, (w) => w`${ea || eb ? "the most loaded" : "each"} anchor, ${phiSteelT} x ${measure(a.stress_area_in2, "in²", 3)} in² x futa ${measure(futa, "psi", 0)} psi`);
      // 17.10.5.3(a): every concrete mode has to outlast 1.2 times the steel, both at nominal strength.
      const outlast = (what: string, share: number, nominal: number) => {
        if (byT?.by !== "ductile_steel") return;
        const need = (1.2 * a.stress_area_in2 * futa * share) / most;
        add(`ductile_${what.replace(/ /g, "_")}`, `Steel yields before the concrete: ${what}`, need, nominal, ["aci17_seismic_tension"], d.name, () => "1.2 times the steel's nominal strength against the concrete's");
      };
      if (byT?.by === "ductile_steel") {
        if (!a.ductile) say17("The anchors are to yield in an earthquake (17.10.5.3(a)), and their steel is stated as not ductile.");
        if (!byT.held_against_buckling) say17("The anchors are to yield in an earthquake (17.10.5.3(a)): protect them against buckling when the load reverses.");
        const reach = 8 * da;
        best.set("stretch", { key: "stretch", label: "Length of rod free to stretch", utilisation: reach / byT.stretch_length_in, cite: [methodCite("aci17_seismic_tension")], ...say((w) => w`${inch(byT.stretch_length_in)} in. vs the least ${inch(reach)} in.`) });
        if (!byT.threaded_full_length) best.set("steel_ratio", { key: "steel_ratio", label: "Rod's futa over fya", utilisation: 1.3 / (a.futa_psi / a.fya_psi), cite: [methodCite("aci17_seismic_tension")], ...say(() => `${fmt(a.futa_psi / a.fya_psi, 2)} vs the least 1.30 for a rod threaded over part of its length`) });
      }
      if (breaks) {
        const off17 = psiEc(1.5 * hefUsed);
        const nominal = ncb.ncbg * off17;
        const cap = phiT * down * nominal;
        const load = d.tension_lb * nShare;
        t = Math.max(t, load / cap);
        add("breakout_tension", "Concrete breakout in tension", load, cap, tensionBy(off17 < 1 ? [...breakoutBy, "aci17_eccentric"] : breakoutBy), d.name, (w) => w`${groupWords(ga.count * gb.count)}, hef ${inch(hefUsed)} in.${hefUsed < hef ? " (reduced: three or more near edges)" : ""}, ANc/ANco ${fmt(ncb.anc / ncb.anco, 3)}, edge factor ${fmt(ncb.psiEd, 3)}${off17 < 1 ? `, off-centre factor ${fmt(off17, 3)}` : ""}, ${k.cracked ? "cracked" : "uncracked"}${quakeWords}`);
        outlast("breakout", nShare, nominal);
      }
      const own17 = (key: string, label: string, nominal: number, phi: number, methods: readonly PadMethodId[], how: (w: Words) => string) => {
        const cap = phi * down * nominal;
        t = Math.max(t, each / cap);
        add(key, label, each, cap, tensionBy(methods), d.name, (w) => `${how(w)}${quakeWords}`);
        outlast("pullout", most, nominal);
      };
      if (a.type === "cast_in_hooked" && a.hook_in !== undefined) { const hook = a.hook_in; own17("pullout", "Pullout of the hook", pulloutHooked(c, hook, da), PHI_CONCRETE, ["aci17_pullout_hook"], (w) => w`each anchor, 0.70 x ${k.cracked ? "1.0" : "1.4"} x 0.9 x f'c x eh ${inch(hook)} in. x ${inch(da)} in.`); }
      if (q && q.mechanism !== "adhesive") {
        const np = resistsQuakes && given.kind === "seismic" ? q.seismic?.np_lb ?? (q.pullout === "does_not_govern" ? null : undefined) : q.pullout === "does_not_govern" ? null : q.pullout?.np_lb;
        if (np === undefined) say17(`Pullout in an earthquake: state Np from the simulated seismic tests of report ${q.report.id} (qualification.seismic.np_lb).`);
        else if (np !== null) own17("pullout", "Pullout", np, phiT, ["aci17_post_installed"], () => `each anchor, ${phiT} x Np of report ${q.report.id}`);
      }
      if (q?.mechanism === "adhesive" && q.bond) {
        const tau = resistsQuakes && given.kind === "seismic" ? q.seismic?.tau_psi : q.bond.tau_psi;
        if (tau === undefined) say17(`Bond in an earthquake: state the bond stress from the simulated seismic tests of report ${q.report.id} (qualification.seismic.tau_psi).`);
        else {
          const cna = 10 * da * Math.sqrt(q.bond.tau_uncracked_psi / 1100);
          const [xa, xb] = [grouped(along, 2 * cna), grouped(across, 2 * cna)];
          const b = bondStrength(c, { tau, tauUncracked: q.bond.tau_uncracked_psi, da, hef, edgesX: xa.edges, edgesY: xb.edges, spreadX: xa.spread, spreadY: xb.spread, count: xa.count * xb.count, cac: q.critical_edge_in });
          const share = xa.share < 1 && xb.share < 1 ? most : xa.share < 1 ? topA : xb.share < 1 ? topB : 1;
          const nominal = b.nag * (xa.share === 1 && ea ? eccentricityFactor(ea, cna) : 1) * (xb.share === 1 && eb ? eccentricityFactor(eb, cna) : 1);
          const cap = phiT * down * nominal;
          t = Math.max(t, (d.tension_lb * share) / cap);
          add("bond", "Bond of the adhesive", d.tension_lb * share, cap, tensionBy(["aci17_bond"]), d.name, (w) => w`${groupWords(xa.count * xb.count)}, bond stress ${measure(tau, "psi", 0)} psi of report ${q.report.id}${quakeWords}`);
          outlast("bond", share, nominal);
          if (d.sustained_lb === undefined) say17(`Tension that is always there (17.5.2.2): say how much of ${d.name} is (sustained_lb, 0 for none).`);
          else if (d.sustained_lb > 0) add("bond_sustained", "Bond under the tension that is always there", d.sustained_lb * most, 0.55 * phiT * b.nba, ["aci17_bond"], d.name, () => `each anchor, 0.55 x ${phiT} x Nba`);
        }
      }
      if (a.type === "cast_in_headed" && a.bearing_area_in2 !== undefined) {
        const abrg = a.bearing_area_in2;
        own17("pullout", "Pullout of the head", pulloutHeaded(c, abrg), PHI_CONCRETE, ["aci17_pullout"], (w) => w`${ea || eb ? "the most loaded" : "each"} anchor, 0.70 x ${k.cracked ? "1.0" : "1.4"} x 8 x Abrg ${measure(abrg, "in²", 3)} in² x f'c`);
        for (const [own, other] of [[along, across], [across, along]] as const) {
          const ca1 = Math.min(...own.edges);
          if (hef <= 2.5 * ca1) continue;
          const g = grouped(other, 6 * ca1);
          const nominal = sideFaceBasic(c, ca1, abrg) * (g.count > 1 ? 1 + g.spread / (6 * ca1) : sideFaceCorner(ca1, Math.min(...g.edges)));
          const cap = PHI_CONCRETE * down * nominal;
          // The row beside the face takes its share of the rows. ACI gives no factor for a load off along the face, so each anchor is then given the most loaded one's.
          const share = ea || eb ? g.count * most : g.share / own.count;
          const load = d.tension_lb * share;
          outlast(`side face ${own === along ? "along" : "across"}`, share, nominal);
          t = Math.max(t, load / cap);
          add(`side_face_${own === along ? "along" : "across"}`, `Side-face blowout, ${own === along ? "end" : "side"} face`, load, cap, tensionBy(["aci17_side_face"]), d.name, (w) => w`${groupWords(g.count)}, ca1 ${inch(ca1)} in. under 0.4 hef${quakeWords}`);
        }
      }
    }
    const loads = [{ load: d.along_lb, own: along, other: across, name: "along", e: off.shear_along_in }, { load: d.across_lb, own: across, other: along, name: "across", e: off.shear_across_in }];
    const vTotal = Math.hypot(d.along_lb, d.across_lb);
    if (vTotal > 0) {
      // Off to its side, a shear loads one row of anchors unevenly. With rows both ways it also twists the group, which these equations don't cover.
      const twisted = loads.filter((l) => l.load > 0 && l.e !== 0);
      for (const l of twisted) if (l.other.count === 1 || l.own.count > 1 || a.in_shear < n) say17(`${d.name} is off to the side of its shear ${l.name}, and ${l.other.count === 1 ? "one line of anchors has nothing beside it to hold the twist" : l.own.count > 1 ? "the anchors stand in rows both ways, so it twists them" : "not every anchor takes shear"}: the force on each anchor has to come from an analysis of the group.`);
      const topShare = (l: (typeof loads)[number]) => (l.e !== 0 && l.other.count > 1 && l.own.count === 1 && a.in_shear === n ? Math.max(...lineShares(l.other, l.e)) : 1 / a.in_shear);
      const each = Math.hypot(...loads.map((l) => l.load * topShare(l)));
      const reported = q ? (resistsQuakes && given.kind === "seismic" ? q.seismic?.steel_shear_lb : q.steel_shear_lb) : undefined;
      const steel = phiSteelV * (reported ?? 0.6 * a.stress_area_in2 * futa) * (a.grout_pad ? 0.8 : 1);
      v = Math.max(v, each / steel);
      if (reported !== undefined) add("steel_shear", "Anchor steel in shear", each, steel, shearBy(steelMethods("aci17_post_installed")), d.name, () => `each of ${a.in_shear} in shear, ${phiSteelV} x Vsa of report ${q?.report.id ?? ""}${a.grout_pad ? " x 0.80 for the grout pad" : ""}`);
      else { add("steel_shear", "Anchor steel in shear", each, steel, shearBy(steelMethods("aci17_steel_shear")), d.name, (w) => w`${twisted.length ? "the most loaded" : "each"} of ${a.in_shear} in shear, ${phiSteelV} x 0.6 x ${measure(a.stress_area_in2, "in²", 3)} in² x futa ${measure(futa, "psi", 0)} psi${a.grout_pad ? " x 0.80 for the grout pad" : ""}`); }
      if (breaks) {
        let both = 0;
        for (const l of loads) {
          const { load, own, other, name, e } = l;
          if (load <= 0) continue;
          let worst = 0;
          // Toward the nearer edge ahead, and along the nearer edge beside it. The load can act either way.
          for (const parallel of [false, true]) {
            const [ahead, beside] = parallel ? [other, own] : [own, other];
            const ca1 = Math.min(...ahead.edges);
            const row = grouped(ahead, 3 * ca1);
            const g = grouped(beside, 3 * ca1);
            // Rows close enough to share concrete: the row at the edge is given the whole load.
            const share = row.share * g.share === 1 ? load : load * Math.max(row.share * g.share, topShare(l));
            const b = breakoutShear(c, { ca1, ca2: g.edges, sPerp: g.spread, count: g.count, ha: k.thickness_in, da, hef, parallel, ...(q ? { bearingLength: q.load_bearing_length_in } : {}) });
            const uneven = e !== 0 && !parallel && g.share === 1 ? eccentricityFactor(e, 1.5 * b.c1) : 1;
            const cap = PHI_CONCRETE * b.vcbg * uneven;
            worst = Math.max(worst, share / cap);
            add(`breakout_shear_${name}_${parallel ? "beside" : "ahead"}`, `Concrete breakout in shear ${name}, ${parallel ? "to the edge beside it" : "toward the edge ahead"}`, share, cap, shearBy(parallel ? ["aci17_breakout_shear", "aci17_shear_parallel"] : uneven < 1 ? ["aci17_breakout_shear", "aci17_eccentric"] : ["aci17_breakout_shear"]), d.name,
              (w) => w`${groupWords(g.count)}, ca1 ${inch(b.c1)} in., AVc/AVco ${fmt(b.avc / b.avco, 3)}, edge factor ${fmt(b.psiEd, 3)}, thickness factor ${fmt(b.psiH, 3)}${uneven < 1 ? `, off-centre factor ${fmt(uneven, 3)}` : ""}, ${k.cracked ? "cracked" : "uncracked"}`);
          }
          both += worst;
        }
        if (d.along_lb > 0 && d.across_lb > 0) {
          const had = best.get("breakout_shear_both");
          if (!had || had.utilisation < both) best.set("breakout_shear_both", { key: "breakout_shear_both", label: "Concrete breakout, shear both ways", utilisation: both, cite: [methodCite("aci17_breakout_shear")], ...say(() => `${d.name}: the two directions' ratios are added, on the safe side`) });
        }
        v = Math.max(v, both);
        // Bond can hold an adhesive anchor to less than its breakout.
        let ncpg = ncb.ncbg;
        const pryTau = q?.mechanism === "adhesive" ? (resistsQuakes && given.kind === "seismic" ? q.seismic?.tau_psi : q.bond?.tau_psi) : undefined;
        if (q?.bond && pryTau !== undefined) ncpg = Math.min(ncpg, bondStrength(c, { tau: pryTau, tauUncracked: q.bond.tau_uncracked_psi, da, hef, edgesX: ga.edges, edgesY: gb.edges, spreadX: ga.spread, spreadY: gb.spread, count: ga.count * gb.count, cac: q.critical_edge_in }).nag);
        const apart = ga.share * gb.share;
        const uneven = apart === 1 ? twisted.reduce((x, l) => x * eccentricityFactor(l.e, 1.5 * hefUsed), 1) : 1;
        const pry = PHI_CONCRETE * pryoutFactor(hef) * ncpg * uneven;
        const load = apart === 1 ? vTotal : Math.max(vTotal * apart, each);
        v = Math.max(v, load / pry);
        add("pryout", "Concrete pryout", load, pry, shearBy(["aci17_pryout", ...breakoutBy.slice(0, 1)]), d.name, () => `0.70 x ${pryoutFactor(hef)} x Ncbg of ${groupWords(ga.count * gb.count)}`);
      }
    }
    if (t > 0 && v > 0) {
      const u = anchorInteraction(t, v);
      const had = best.get("interaction");
      if (!had || had.utilisation < u) best.set("interaction", { key: "interaction", label: "Tension and shear together", utilisation: u, cite: [methodCite("aci17_interaction")], ...say(() => `${d.name}: ${fmt(t, 3)} in tension and ${fmt(v, 3)} in shear${t > 0.2 && v > 0.2 ? ", their sum against 1.2" : ", one of them at or under 0.2"}`) });
    }
  }
  const least = (key: string, label: string, actual: number, need: number) => best.set(key, { key, label, utilisation: need / actual, cite: [methodCite("aci17_detailing")], ...say((w) => w`${inch(actual)} in. vs the least ${inch(need)} in.`) });
  const spacing = Math.min(along.count > 1 ? along.spacing : Infinity, across.count > 1 ? across.spacing : Infinity);
  if (cast) {
    if (Number.isFinite(spacing)) least("spacing", "Anchor spacing", spacing, (a.torqued ? 6 : 4) * da);
    least("edge", "Anchor edge distance", Math.min(...along.edges, ...across.edges), a.torqued ? 6 * da : Math.max(k.cover_in, 2 * k.aggregate_in));
  }
  if (q) {
    if (Number.isFinite(spacing)) least("spacing", "Anchor spacing", spacing, q.least.spacing_in);
    least("edge", "Anchor edge distance", Math.min(...along.edges, ...across.edges), Math.max(q.least.edge_in, k.cover_in));
    least("thickness", "Concrete thickness", k.thickness_in, q.least.thickness_in);
  }
  const checks = [...best.values()];
  const worst = checks.reduce<Check | null>((x, y) => (x && x.utilisation >= y.utilisation ? x : y), null);
  return { status: checks.some((x) => !passes(x)) ? "fails" : open.length ? "incomplete" : "passes", checks, open, worst: open.length || !worst ? null : { label: worst.label, utilisation: worst.utilisation } };
}

type Citation = CalcValue["cite"][number];
const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });

export const WOOD_ANCHORAGE_NOTICE = "A design aid, not a finding of ACI 318 compliance. Compare the loads, every stated value and each result with the project's own calculations and the ACI 318 text before relying on it.";
export const WOOD_ANCHORAGE_NOT_CHECKED =
  "Not checked: how an anchor installed after the pour is drilled, cleaned and set (its evaluation report says), the plate and its prying, anchor reinforcement, other anchors close enough to share the concrete, the footing or stem wall itself, the plate washers, and the wood on the bolts (struct.wood_connection, struct.wood_connected_member). A building code may give sill bolts rules of its own: this calc doesn't apply them. The clauses were read in reproduced and secondary copies, not the licensed ACI 318-19: each citation says so where it bears.";

export function runWoodAnchorage(raw: unknown): CalcOutput<WoodAnchorageResult | null> {
  const p = woodAnchorageInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(WOOD_ANCHORAGE_NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  if (!WOOD_ANCHORAGE_RULES.some((r) => r.edition === i.aci.edition)) return refusedOutput(WOOD_ANCHORAGE_NOTICE, "refused", [{ message: `aci: ACI 318 ${i.aci.edition} is not implemented for anchors here (only 2019 is), and no edition stands in for another.` }]);
  const r = woodAnchorage(i);
  const props = [stated("Concrete", i.concrete.source), stated("Anchors", i.anchors.source)];
  const cites = [...new Map([...r.checks.flatMap((c) => c.cite), ...props].map((c) => [c.text, c] as const)).values()];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], by: CalcValue["cite"] = cites): CalcValue => ({ key, label, value, unit, cite: by });
  const values: CalcValue[] = [
    v("status", "Design status", r.status, null),
    v("aci_edition", "ACI 318 edition (the project's Code of Record)", i.aci.edition, null, [stated("ACI 318 Code of Record", i.aci.source_reference)]),
    v("concrete", "Concrete at the anchors", i.concrete.cracked ? "cracked" : "uncracked", null, props),
    v("seismic", "Seismic Design Category", i.seismic.sdc, null, [stated("Seismic Design Category", i.seismic.source)]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    ...(r.worst ? [v("governing", "Governing check", r.worst.label, null), v("max_utilisation", "Largest demand ÷ limit", ratio(r.worst.utilisation), "1")] : []),
    v("passes", "Every mode that applies is checked and within its limit", r.status === "passes", null),
  ];
  const a = i.anchors;
  const steps: CalcStep[] = [
    { label: "Anchors", detail: `${a.along.count * a.across.count} ${a.type.replace(/_/g, " ")}, ${fmt(a.diameter_in, 3)} in., embedded ${fmt(a.embedment_in)} in. in ${fmt(i.concrete.thickness_in)} in. of ${fmt(round(i.concrete.fc_psi, 0), 0)} psi concrete`, cite: props },
    { label: "Loads, strength level", detail: i.demands.map((d) => `${d.name}: ${[d.tension_lb ? `${fmt(d.tension_lb, 0)} lb up` : "", d.along_lb ? `${fmt(d.along_lb, 0)} lb along` : "", d.across_lb ? `${fmt(d.across_lb, 0)} lb across` : ""].filter(Boolean).join(", ") || "no load"}`).join("; "), cite: [stated("Stated loads", [...new Set(i.demands.map((d) => d.source))].join("; ").slice(0, 300))] },
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const name = i.mark ?? "Anchors";
  const issues: CalcIssue[] = [
    { severity: "info", message: WOOD_ANCHORAGE_NOTICE, cite: [] }, { severity: "info", message: WOOD_ANCHORAGE_NOT_CHECKED, cite: [] },
    ...r.open.map((m): CalcIssue => ({ severity: "error", message: `${name}: not checked. ${m}`, cite: [] })),
    ...r.checks.filter((c) => !passes(c)).map((c): CalcIssue => ({ severity: "error", message: `${name}: ${c.label} is over its limit, ${c.words}`, cite: c.cite })),
  ];
  return { values, steps, issues, detail: r };
}

/** One 5/8 in. hold-down rod in an 18 in. deep footing, sample values. */
export const WOOD_ANCHORAGE_EXAMPLE: WoodAnchorageInput = {
  aci: { edition: "2019", source_reference: "SAMPLE: the project's ACI 318 Code of Record, for the worked example" },
  mark: "Hold-down rod",
  concrete: { fc_psi: 3_000, lambda: 1, cracked: true, thickness_in: 18, edges_in: { along: [12, 60], across: [12, 12] }, cover_in: 3, aggregate_in: 0.75, source: "SAMPLE: S-001 general notes" },
  anchors: { type: "cast_in_headed", diameter_in: 0.625, embedment_in: 10, stress_area_in2: 0.226, bearing_area_in2: 0.671, fya_psi: 36_000, futa_psi: 58_000, ductile: true, torqued: false, in_shear: 1, source: "SAMPLE: F1554 Grade 36 rod with a heavy hex nut" },
  seismic: { sdc: "B", source: "SAMPLE" },
  concentric: true,
  load_level: "strength",
  demands: [{ name: "0.9D + 1.0W", kind: "wind", tension_lb: 4_000, source: "SAMPLE load" }],
};

export const WOOD_ANCHORAGE_CALC = defineCalc({
  id: WOOD_ANCHORAGE_CALC_ID,
  version: "1.1.0",
  domain: "struct",
  title: "Anchors under wood framing (ACI 318-19 Chapter 17)",
  summary:
    "Anchors for a sill, a hold-down or a post base by ACI 318-19 Chapter 17, at strength level: steel, concrete breakout, pullout of a head or hook, side-face blowout and bond in tension; steel, breakout toward and along the edges, and pryout in shear; the two together; spacing and edge distance. Cracked or uncracked is stated. Loads off the middle of a group, SDC C to F by 17.10, and anchors installed after the pour on the values of the evaluation report you name. Every property is stated with its source, and anything that applies and is not stated makes the result incomplete.",
  codeFamily: null,
  needsModel: false,
  input: woodAnchorageInputSchema,
  example: WOOD_ANCHORAGE_EXAMPLE,
  run: (input) => runWoodAnchorage(input),
});
