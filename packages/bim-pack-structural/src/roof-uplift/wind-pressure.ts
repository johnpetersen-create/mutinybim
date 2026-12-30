// SPDX-License-Identifier: Apache-2.0
/**
 * Net wind uplift pressure on a roof from a site the engineer states, by
 * ASCE 7-16 or 7-22. The velocity pressure, the exposure coefficient, the
 * ground elevation factor and the internal pressure are worked out; the
 * external coefficient is not. It comes from a licensed figure (Figs. 27.3-1,
 * 28.3-1 and 30.3-2 and their neighbors) for one zone, wind direction, roof
 * angle and effective wind area, so the engineer states it with its source.
 *
 *   qh = 0.00256 Kz Kzt Ke V^2           (26.10-1; psf, mph)
 *   p  = qh Kd [(GC) - (GCpi)]           (27.3-1, 28.3-1, 30.3-1)
 *
 * ASCE 7-16 puts Kd inside qh and 7-22 puts it in the pressure: the product
 * is the same, and it is applied once here. The pressure is square to the
 * roof, so its vertical part on the roof's plan area is the same number, for
 * any slope. Positive internal pressure adds to uplift and governs it.
 *
 * Not covered: tornado loads (7-22 Chapter 32), a building over 60 ft by the
 * envelope or components methods, flexible buildings, and the reduction of
 * internal pressure in a large open volume (26.13.1).
 */

import { windVelocityPressurePsf } from "../wind-velocity";

export type WindEdition = "2016" | "2022";
export type WindExposure = "B" | "C" | "D";
export type WindEnclosure = "enclosed" | "partially_enclosed" | "partially_open" | "open";
/** directional: Chapter 27, main system. envelope: Chapter 28, main system of a low building. components: Chapter 30, components and cladding. */
export type WindMethod = "directional" | "envelope" | "components";
export interface WindSite {
  readonly speedMph: number;
  readonly exposure: WindExposure;
  readonly meanRoofHeightFt: number;
  readonly leastWidthFt: number;
  readonly enclosure: WindEnclosure;
  readonly kzt: number;
  /** Ground above sea level. Absent: Ke is 1.0, which 26.9 allows anywhere. */
  readonly elevationFt?: number | undefined;
}

/** Table 26.11-1: the power law's exponent and gradient height, ft, and the coefficient of Kz's formula (Table 26.10-1, note 1). */
const TERRAIN: Readonly<Record<WindEdition, { readonly k: number; readonly of: Readonly<Record<WindExposure, readonly [alpha: number, zg: number]>> }>> = {
  "2016": { k: 2.01, of: { B: [7, 1200], C: [9.5, 900], D: [11.5, 700] } },
  "2022": { k: 2.41, of: { B: [7.5, 3280], C: [9.8, 2460], D: [11.5, 1935] } },
};
/** Table 26.13-1. */
const INTERNAL: Readonly<Record<WindEnclosure, number>> = { enclosed: 0.18, partially_enclosed: 0.55, partially_open: 0.18, open: 0 };
/** Table 26.6-1, buildings. */
export const WIND_KD = 0.85;
/** 30.2.2: the least net pressure on components and cladding, psf. */
export const LEAST_COMPONENT_PSF = 16;

/** Kz at a height, ft. Chapter 28 takes 0.70 below 30 ft in Exposure B (Table 26.10-1's footnote). */
export function windKz(edition: WindEdition, exposure: WindExposure, heightFt: number, method: WindMethod): number {
  if (method === "envelope" && exposure === "B" && heightFt < 30) return 0.7;
  const { k, of } = TERRAIN[edition], [alpha, zg] = of[exposure];
  return k * (Math.min(Math.max(heightFt, 15), zg) / zg) ** (2 / alpha);
}
/** Ke, Table 26.9-1, note 2. */
export const windKe = (elevationFt: number | undefined): number => (elevationFt === undefined ? 1 : Math.exp(-0.0000362 * elevationFt));
/** The width of a roof's edge zones, ft (Figs. 28.3-1 and 30.3-1): the lesser of a tenth of the least width and 0.4h, and at least 4% of that width and 3 ft. */
export const windEdgeWidth = (leastWidthFt: number, heightFt: number): number => Math.max(Math.min(0.1 * leastWidthFt, 0.4 * heightFt), 0.04 * leastWidthFt, 3);

export interface WindPressure {
  readonly kz: number; readonly ke: number; readonly gcpi: number;
  /** 0.00256 Kz Kzt Ke Kd V^2, psf: the same in both editions. */
  readonly qKd: number;
  /** Net uplift, psf, strength level, on the roof's plan area. */
  readonly psf: number;
  /** The 16 psf least governs. */
  readonly least: boolean;
}
/** Net uplift for one stated external coefficient, G included (negative is suction). `internal` false: an overhang, whose coefficient already has both faces. */
export function windUplift(edition: WindEdition, site: WindSite, method: WindMethod, coefficient: number, internal: boolean): WindPressure | { readonly refused: string } {
  const h = site.meanRoofHeightFt;
  if (method !== "directional" && h > 60) return { refused: `the ${method === "envelope" ? "envelope method (Chapter 28)" : "components method for low buildings (30.3)"} stops at a mean roof height of 60 ft` };
  if (method === "envelope" && h > site.leastWidthFt) return { refused: "the envelope method (Chapter 28) is for a building no taller than its least width" };
  if (coefficient > 0) return { refused: "an uplift coefficient is suction, so it is negative" };
  const kz = windKz(edition, site.exposure, h, method), ke = windKe(site.elevationFt);
  const qKd = windVelocityPressurePsf(site.speedMph, kz, site.kzt, ke) * WIND_KD;
  const gcpi = internal ? INTERNAL[site.enclosure] : 0;
  const worked = qKd * (gcpi - coefficient);
  const least = method === "components" && worked < LEAST_COMPONENT_PSF;
  return { kz, ke, gcpi, qKd, psf: least ? LEAST_COMPONENT_PSF : worked, least };
}

/**
 * Whether ASCE 7-22 Chapter 32 (tornado loads) applies: Risk Category III or
 * IV, in the tornado-prone region (32.1.1), and a tornado speed of 60 mph or
 * more that is at least 0.5, 0.6 or 0.67 of the basic wind speed in Exposure
 * B, C or D (32.5.2). ASCE 7-16 has no such chapter. The loads themselves are
 * not worked out here, so `required` and `unknown` both leave a path open.
 */
export function tornadoLoads(edition: "2016" | "2022", site: { readonly riskCategory: "I" | "II" | "III" | "IV"; readonly speedMph: number; readonly exposure: "B" | "C" | "D"; readonly tornado?: { readonly prone: boolean; readonly speedMph?: number | undefined; readonly source: string } | undefined } | undefined): { readonly state: "none" | "not_required" | "required" | "unknown"; readonly why: string } {
  if (edition === "2016") return { state: "none", why: "ASCE 7-16 has no tornado loads" };
  if (!site) return { state: "unknown", why: "the site's risk category is not stated" };
  if (site.riskCategory === "I" || site.riskCategory === "II") return { state: "not_required", why: `Risk Category ${site.riskCategory} (32.1.1)` };
  const t = site.tornado;
  if (!t) return { state: "unknown", why: `Risk Category ${site.riskCategory}, and it is not stated whether the site is in the tornado-prone region (site.tornado)` };
  if (!t.prone) return { state: "not_required", why: `outside the tornado-prone region (32.1.1; ${t.source})` };
  if (t.speedMph === undefined) return { state: "unknown", why: `Risk Category ${site.riskCategory} in the tornado-prone region, and the tornado speed is not stated (site.tornado.speedMph)` };
  const least = { B: 0.5, C: 0.6, D: 0.67 }[site.exposure] * site.speedMph;
  if (t.speedMph < 60 || t.speedMph < least) return { state: "not_required", why: `a tornado speed of ${t.speedMph} mph is under ${t.speedMph < 60 ? "60 mph" : `${Math.round(least)} mph, ${{ B: 0.5, C: 0.6, D: 0.67 }[site.exposure]} of the wind speed`} (32.5.2; ${t.source})` };
  return { state: "required", why: `Risk Category ${site.riskCategory}, ${t.speedMph} mph (32.5.2; ${t.source})` };
}
