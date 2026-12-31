// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { selectedProduct, type CfsProduct } from "./cfs-catalog";
import { designationKey, parseCfsDesignation } from "./cfs-section";

/**
 * Whether a thin section can be had in strong steel (CFS-P5-06). Sections of 33
 * and 43 mil are usually stocked at 33 ksi, so a framing of them checked at 50
 * may be one nobody can buy. This is about supply. No AISI strength rule says
 * so, and a section's checks are the same either way.
 *
 * A generic section, or a product nobody checked, needs a confirmation for that
 * size, thickness and grade, with where it comes from. One for another section
 * or another grade says nothing of it. A verified product goes by its document.
 */

/** The steel thin sections are usually stocked in, and the thickness from which stronger steel is usual. */
const USUAL_KSI = 33;
const USUAL_FROM_MILS = 54;

const ksi = z.number().finite().min(25).max(100);
export const cfsSupplySchema = z.array(z.strictObject({
  /** The designation in full, which gives its size and thickness: 600S162-43. */
  section: z.string().trim().toUpperCase().max(40).refine((x) => parseCfsDesignation(x).ok, "is not a section's designation, such as 600S162-43"),
  /** The grade, by its yield and tensile strengths. */
  fyKsi: ksi, fuKsi: ksi,
  /** Who confirmed it, and in what: a supplier's quote, a mill certificate, a catalog and its issue. */
  source: z.string().trim().min(2).max(200),
})).min(1).max(40).readonly();
export type CfsSupply = z.output<typeof cfsSupplySchema>[number];

export interface CfsSteelUsed { readonly designation: string; readonly fyKsi: number; readonly fuKsi: number }
interface Strengths { readonly fyKsi: number; readonly fuKsi: number; readonly trackFyKsi?: number | undefined; readonly trackFuKsi?: number | undefined }

/** The steel a section is checked in: its product's, a wall track's own, or the framing's. */
export function steelOf(designation: string, d: Strengths, products: readonly CfsProduct[]): CfsSteelUsed {
  const p = selectedProduct(products, designation);
  const parsed = parseCfsDesignation(designation);
  const track = parsed.ok && parsed.shape.kind === "track";
  return { designation, fyKsi: p?.fyKsi ?? (track ? d.trackFyKsi : undefined) ?? d.fyKsi, fuKsi: p?.fuKsi ?? (track ? d.trackFuKsi : undefined) ?? d.fuKsi };
}

/** Of the sections a framing is made of, the ones nobody has shown can be bought, and the ones somebody has. */
export function steelSupply(used: readonly CfsSteelUsed[], products: readonly CfsProduct[], confirmed: readonly CfsSupply[]): { readonly open: readonly string[]; readonly carried: readonly string[] } {
  const same = (a: number, b: number) => Math.abs(a - b) < 0.05;
  const [open, carried]: [string[], string[]] = [[], []];
  for (const u of used) {
    const p = parseCfsDesignation(u.designation);
    if (!p.ok || p.shape.mils >= USUAL_FROM_MILS || u.fyKsi <= USUAL_KSI || selectedProduct(products, u.designation)?.status === "verified") continue;
    const by = confirmed.find((c) => designationKey(c.section) === designationKey(u.designation) && same(c.fyKsi, u.fyKsi) && same(c.fuKsi, u.fuKsi));
    if (by) carried.push(`${u.designation} can be had with Fy ${u.fyKsi} and Fu ${u.fuKsi} ksi: ${by.source}`);
    else open.push(`${u.designation} with Fy ${u.fyKsi} and Fu ${u.fuKsi} ksi`);
  }
  return { carried, open: open.length ? [`Not known to be available: ${open.join(", ")}. Steel this thin is usually stocked at ${USUAL_KSI} ksi. This is about supply, not a limit on its strength. carries.steel confirms one section in one grade, with a source. A verified product or a steel of ${USUAL_KSI} ksi needs none`] : [] };
}
