// SPDX-License-Identifier: Apache-2.0
import { quantityText, type UnitSystem } from "@permitzip/bim-kernel";
import { stockThickness } from "../calc-words";
import { wallFooting, wallFootingInputSchema } from "../wall-footing";
import { masonryDevelopmentIn, done, f0, f2, open, upTo, type MasonryCheck, type MasonryResult } from "./masonry-strength";
import { rebarOf } from "./masonry-units";

/**
 * What a masonry wall hands on to what is over and under it: the strip footing
 * under it, a masonry wall under or over it, the plate and the connection at
 * its top, and what its seismic design category allows. The footing's own
 * bending and soil bearing go to the wall footing calculation. A connector's
 * strength is its source's: none is worked out or supplied here.
 */

type Out = MasonryResult | { readonly refused: string };
const fit = (c: MasonryCheck): MasonryCheck => ({ ...c, clause: "Fit" });

/** The wall's strip footing. Loads are on each foot of wall, at its base. */
export interface MasonryStripFooting {
  readonly footingId: string; readonly widthIn: number; readonly thicknessIn: number; readonly wallThicknessIn: number;
  readonly fcPsi: number; readonly fyPsi: number; readonly lambda?: number | undefined; readonly coverIn: number;
  readonly deadPlf: number; readonly livePlf: number; readonly factoredPlf?: number | undefined; readonly allowableBearingPsf: number; readonly soilDepthFt: number;
  readonly transverse: { readonly size: number; readonly spacingIn: number }; readonly longitudinal?: { readonly size: number; readonly count: number } | undefined;
  /** The wall's own factored load at its base, which the footing's has to cover. Null where the design has none. */
  readonly wallBasePlf: number | null;
  /** Loads along the wall are stated too: they turn the footing, which a strip under an even load leaves out. */
  readonly turned: boolean;
  readonly source: string;
}
export function checkMasonryStripFooting(i: MasonryStripFooting): Out {
  const parsed = wallFootingInputSchema.safeParse({
    width_ft: i.widthIn / 12, thickness_in: i.thicknessIn, wall_thickness_in: i.wallThicknessIn, wall_type: "masonry", dead_klf: i.deadPlf / 1000, live_klf: i.livePlf / 1000, ...(i.factoredPlf === undefined ? {} : { pu_klf: i.factoredPlf / 1000 }),
    allowable_bearing_psf: i.allowableBearingPsf, soil_depth_ft: i.soilDepthFt, fc_psi: i.fcPsi, fy_psi: i.fyPsi, ...(i.lambda === undefined ? {} : { lambda: i.lambda }), cover_in: i.coverIn,
    transverse_bars: { size: `#${i.transverse.size}`, spacing_in: i.transverse.spacingIn }, ...(i.longitudinal ? { longitudinal_bars: { size: `#${i.longitudinal.size}`, count: i.longitudinal.count } } : {}),
  });
  if (!parsed.success) return { refused: `The wall footing calculation can't take this: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}.` };
  const r = wallFooting(parsed.data);
  const checks: MasonryCheck[] = r.checks.map((c) => ({ ...upTo(`strip_${c.key}`, `Footing: ${c.label.toLowerCase()}`, c.key === "bearing" ? "service" : ["one_way_shear", "flexure", "development"].includes(c.key) ? "strength" : "detailing", c.utilisation, 1, "1", "", `${c.words}. ${i.source}.`), clause: c.cite[0]?.clause ? `ACI 318-19 ${c.cite[0].clause}` : "Fit" }));
  checks.push(i.wallBasePlf === null ? fit(open("strip_load", "Footing: load at least the wall's own", "strength", "lbf", "", "The design states no factored load on the footing to compare with."))
    : fit(upTo("strip_load", "Footing: load at least the wall's own", "strength", i.wallBasePlf, r.pu, "lbf", "", `Each foot. The footing is worked out for ${f0(r.pu)} lb factored (${r.puBasis}).`)));
  if (!i.longitudinal) checks.push({ ...open("strip_longitudinal", "Footing: bars along the wall", "detailing", "in2", "", "State the bars along the footing."), clause: "ACI 318-19 24.4.3.2" });
  if (i.turned) checks.push(fit(open("strip_turning", "Footing: soil pressure from loads along the wall", "service", "psi", "", "Loads along the wall turn the footing in its own length. The wall footing calculation takes an even load only.")));
  return done(checks, { soilPressurePsf: r.bearingPressurePsf, factoredPlf: r.pu, footingWidthIn: i.widthIn });
}

/** Dowels from this wall down into the grouted cells of the masonry wall it stands on. */
export interface MasonryDowelsBelow {
  readonly wallId: string; readonly dowel: number; readonly embedIn: number; readonly fyPsi: number; /** The lower wall's. */ readonly fmPsi: number; readonly coverIn: number;
  /** For each dowel: how far down from the lower wall's top it stands in grout, and how far off that wall's nearest standing bar is. */
  readonly at: readonly { readonly alongIn: number; readonly groutDeepIn: number; readonly barOffIn: number | null }[];
  readonly lowerBar: number | null;
  /** Factored or service, as the design: load down on each foot, the net area it bears on, and the stress allowed on it. */
  readonly bearing: { readonly axialPlf: number; readonly areaIn2: number; readonly allowedPsi: number; readonly clause: string } | null;
}
export function checkMasonryDowelsBelow(i: MasonryDowelsBelow): Out {
  const bar = rebarOf(i.dowel), lower = i.lowerBar === null ? null : rebarOf(i.lowerBar);
  if (!bar || !i.at.length) return { refused: "No dowels are laid into the wall below." };
  const need = masonryDevelopmentIn(bar, i.fyPsi, i.fmPsi, i.coverIn);
  const least = i.at.reduce((a, b) => (b.groutDeepIn < a.groutDeepIn ? b : a));
  const checks: MasonryCheck[] = [
    upTo("below_development", "Dowels: development in the wall below", "strength", need, i.embedIn, "in", "6.1.5.1.1", `By Eq. 6-1 in that wall's grout with ${f2(i.coverIn)} in of cover, for the bar's whole yield strength. A hook is not counted.`),
    fit(upTo("below_grout", "Dowels: grout in the wall below", "detailing", i.embedIn, least.groutDeepIn, "in", "", `The dowel ${f2(least.alongIn)} in along stands in ${f2(least.groutDeepIn)} in of grout from the top of ${i.wallId}. Every other has at least as much.`)),
  ];
  // Past the dowels the lower wall carries the pull with its own bars, lapped with these.
  const far = i.at.reduce((a, b) => ((b.barOffIn ?? Infinity) > (a.barOffIn ?? Infinity) ? b : a));
  if (!lower || far.barOffIn === null) checks.push(open("below_lap", "Dowels: lap with the lower wall's bars", "detailing", "in", "6.1.6.1.1", `${i.wallId} has no standing bar at every dowel, so what carries the pull on down is not shown.`));
  else {
    const larger = bar.diameterIn > lower.diameterIn ? bar : lower, lap = masonryDevelopmentIn(larger, i.fyPsi, i.fmPsi, i.coverIn);
    checks.push(upTo("below_lap", "Dowels: lap with the lower wall's bars", "detailing", lap, i.embedIn, "in", "6.1.6.1.1", "Least lap by Eq. 6-1 for the larger of the two bars."));
    checks.push(upTo("below_lap_apart", "Dowels: distance from the bars they lap", "detailing", far.barOffIn, Math.min(8, lap / 5), "in", "6.1.6.1.1", `The dowel ${f2(far.alongIn)} in along. Lapped bars that don't touch are at most a fifth of the lap or 8 in apart.`));
    checks.push(upTo("below_area", "Dowels: area against the lower wall's bars", "detailing", bar.areaIn2, lower.areaIn2, "in2", "6.1.6.1.1", "The bars they lap are no smaller."));
  }
  checks.push(!i.bearing ? open("below_bearing", "Bearing on the wall below", "strength", "psi", "9.1.4 and 9.1.8", "State the load this wall puts on the one below.")
    : upTo("below_bearing", "Bearing on the wall below", "strength", i.bearing.axialPlf / i.bearing.areaIn2, i.bearing.allowedPsi, "psi", i.bearing.clause, `Spread evenly over ${f2(i.bearing.areaIn2)} in2 on each foot, the less of the two walls' net areas.`));
  return done(checks, { developmentIn: need });
}

/** The load a masonry wall above puts on this one, against what this one is checked for. */
export function checkLoadFromAbove(i: { readonly wallId: string; readonly axialPlf: number; readonly wallPsf: number; readonly heightFt: number; readonly statedPlf: number }): MasonryResult {
  const down = i.axialPlf + i.wallPsf * i.heightFt;
  return done([fit(upTo("load_above", "Load stated down this wall: at least what the wall above puts on it", "strength", down, i.statedPlf, "lbf", "", `Each foot: ${f0(i.axialPlf)} lb on ${i.wallId} and ${f2(i.heightFt)} ft of it at ${f2(i.wallPsf)} psf. What its lintels gather beside openings is not added.`))], { fromAbovePlf: down });
}

export interface TopLoads { readonly upliftPlf: number; readonly alongPlf: number; readonly acrossPlf: number }
/** What holds the wall's top: the connection to a floor or roof, against the strength its source states, and the plate at each bolt. */
export interface MasonryTopConnection extends TopLoads {
  readonly source: string;
  readonly strength: TopLoads & { readonly source: string };
  /** On each bolt, where a plate is bolted down. */
  readonly plate?: { readonly upliftLb: number; readonly alongLb: number; readonly acrossLb: number; readonly source: string } | undefined;
  /** The most plate one bolt takes, feet. Null where no bolts are laid. */
  readonly mostShareFt: number | null;
  /** What the wall's own check leans on its top, each foot, and the loads its bolts are checked for. */
  readonly leanPlf: number | null; readonly bolts: TopLoads | null;
}
/** The line-load checks use a one-foot strip. Keep its exact width in either display system. */
export function masonryStripBasis(units?: UnitSystem): string {
  return units === "metric" ? `per ${stockThickness(304.8, units)}` : "each foot";
}

export function checkMasonryTopConnection(i: MasonryTopConnection, units?: UnitSystem): MasonryResult {
  const parts = (key: string, what: string, load: readonly [number, number, number], has: readonly [number, number, number], source: string): MasonryCheck[] => {
    const names = ["uplift", "along the wall", "across the wall"], keys = ["uplift", "along", "across"];
    const each = names.map((n, k) => ({ ...upTo(`${key}_${keys[k] ?? ""}`, `${what}: ${n}`, "strength", load[k] ?? 0, has[k] ?? 0, "lbf", "", `As stated: ${source}.`), clause: "Stated strength" }));
    // No source gives a rule for them together, so the parts used are added.
    const used = load.reduce((n, x, k) => n + (x > 0 ? x / Math.max(has[k] ?? 0, 1e-9) : 0), 0);
    return load.filter((x) => x > 0).length > 1 ? [...each, { ...upTo(`${key}_together`, `${what}: loads together`, "strength", used, 1, "1", "", "The part of each strength used, added. That is never less than a curved rule would give."), clause: "Stated strength" }] : each;
  };
  const checks = parts("connection", `Connection at the top, ${masonryStripBasis(units)}`, [i.upliftPlf, i.alongPlf, i.acrossPlf], [i.strength.upliftPlf, i.strength.alongPlf, i.strength.acrossPlf], i.strength.source);
  checks.push(i.leanPlf === null ? fit(open("connection_lean", "Connection: at least what the wall's top leans on it", "strength", "lbf", "", "State the load across the wall."))
    : fit(upTo("connection_lean", "Connection: at least what the wall's top leans on it", "strength", i.leanPlf, i.acrossPlf, "lbf", "", "Each foot. The wall is checked as held at its top, so the connection carries at least this much.")));
  if (i.mostShareFt !== null) {
    if (i.bolts) for (const k of ["upliftPlf", "alongPlf", "acrossPlf"] as const) checks.push(fit(upTo(`bolts_${k.slice(0, -3)}`, `Bolts: ${k === "upliftPlf" ? "uplift" : k === "alongPlf" ? "along the wall" : "across the wall"}, at least what the connection carries`, "strength", i[k], i.bolts[k], "lbf", "", "Each foot.")));
    const s = i.mostShareFt;
    if (i.plate) checks.push(...parts("plate", `Plate (${quantityText(units, "length", s, "ft")} per bolt)`, [i.upliftPlf * s, i.alongPlf * s, i.acrossPlf * s], [i.plate.upliftLb, i.plate.alongLb, i.plate.acrossLb], i.plate.source));
    else checks.push(fit(open("plate", "Plate at each bolt", "strength", "lbf", "", "State what the plate, its bolt holes and washers carry at one bolt, and where that is worked out.")));
  }
  return done(checks, i.mostShareFt === null ? {} : { mostShareFt: i.mostShareFt });
}

export const SEISMIC_CATEGORIES = ["A", "B", "C", "D", "E", "F"] as const;
export type SeismicCategory = (typeof SEISMIC_CATEGORIES)[number];
export type MasonrySeismicType = "plain" | "ordinary" | "intermediate" | "special";
/** The highest category each kind of wall may resist earthquakes in, by 7.3.2 and 7.4. */
const HIGHEST: Readonly<Record<MasonrySeismicType, SeismicCategory>> = { plain: "B", ordinary: "C", intermediate: "C", special: "F" };
/** Whether a kind of wall may be used in a seismic design category. Heights and response factors are the loading standard's. */
export function checkMasonrySeismicUse(i: { readonly category: SeismicCategory; readonly resists: boolean; readonly types: readonly MasonrySeismicType[]; readonly plain: boolean; readonly source: string }): MasonryResult {
  const rank = (c: SeismicCategory) => SEISMIC_CATEGORIES.indexOf(c), checks: MasonryCheck[] = [];
  const row = (key: string, label: string, ok: boolean, how: string): MasonryCheck => ({ ...open(key, label, "detailing", "1", "7.4", how), status: ok ? "ok" : "over" });
  if (!i.resists && i.types.length) checks.push(row("seismic_role", "Part of the lateral system", false, "The wall is stated as no part of the lateral system, and its design states loads along it."));
  if (i.resists) {
    for (const t of i.types.length ? [...new Set(i.types)] : [i.plain ? "plain" as const : "ordinary" as const]) {
      const most = HIGHEST[t];
      checks.push(row(`seismic_${t}`, `${t === "plain" ? "An unreinforced" : t === "ordinary" ? "An ordinary reinforced" : t === "intermediate" ? "An intermediate reinforced" : "A special reinforced"} shear wall in category ${i.category}`, rank(i.category) <= rank(most), `Allowed up to category ${most}. ${i.source}. Height limits and response factors are not checked.`));
    }
  } else if (rank(i.category) >= rank("C")) {
    checks.push(open("seismic_reinforcement", "Least reinforcement of a wall outside the lateral system", "detailing", "1", "7.4", `From category C on such a wall is reinforced in one direction at least${i.plain ? ", and this one has no vertical bars" : ""}. The amounts are not checked here.`));
  } else checks.push(row("seismic_role", `Outside the lateral system in category ${i.category}`, true, `${i.source}. Its isolation from what does resist earthquakes is not checked.`));
  return done(checks, {});
}
