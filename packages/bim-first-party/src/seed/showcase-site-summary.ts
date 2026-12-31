// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { evaluateSiteStatistics } from "@permitzip/bim-pack-civil";
import { schematicProForma, siteSummary, siteSummaryNoteCommands, siteSummaryOptions, type ProFormaInput, type SiteSummary, type SiteSummaryInput } from "@permitzip/bim-pack-development";
import { compareDesignOptions } from "@permitzip/bim-pack-thermal";
import { DESIGN_OPTIONS } from "./showcase-design-options";

/**
 * G-011: a one-page site summary of Parcel B-1, worked at seed time by the same
 * reads behind `documents.siteSummarySheet`: the civil site statistics for zoning
 * fit and yield, and a schematic pro forma for cost. The pro forma's amounts are
 * withheld, as on G-901. Whole-site carbon remains unestimated. The comparison
 * shows only the slab contribution, with an illustrative factor. FAR is
 * unverified. The model includes floors beyond the parcel. No verdict.
 */
export const SITE_SUMMARY_SHEET = "sheet-g011";
export const SITE_SUMMARY_PARCEL = "civil-parcel-1";

const TABLE = "Synthetic C-2 zoning table (made-up figures)";
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });

/** The same sources as the site-summary-sheet example: every control stated, the FAR limit not checked. */
export const SHOWCASE_SITE_SUMMARY_SOURCES: NonNullable<SiteSummaryInput["sources"]> = {
  far: { source: "FAR limit stored on the parcel, not yet checked against the code" },
  impervious: { source: `${TABLE}, impervious coverage`, verified: true },
  openSpace: { source: `${TABLE}, open space`, verified: true },
  parking: { source: `${TABLE}, parking ratio`, verified: true },
  ada: { source: "2010 ADA 208.2 table", verified: true },
  setbacks: { source: `${TABLE}, yards`, verified: true },
  easements: { source: "Synthetic plat easements (made up)", verified: true },
};

/** PLACEHOLDER assumptions, made up for the Showcase. The page withholds the amounts. */
export const SHOWCASE_SITE_SUMMARY_PRO_FORMA: ProFormaInput = {
  currency: "USD",
  columns: "none",
  capRate: 0.06,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  land: usd(2_500_000),
  uses: {
    residential: { label: "Residential", hardCost: { amount: usd(190), per: "ft2" }, rent: { amount: usd(2_400), per: "unit", period: "month" }, units: 24 },
    parking_garage: { label: "Structured parking", hardCost: { amount: usd(24_000), per: "stall" }, rent: { amount: usd(80), per: "stall", period: "month" } },
    office_space: { label: "Office", hardCost: { amount: usd(240), per: "ft2" }, rent: { amount: usd(36), per: "ft2", period: "year" } },
  },
  ignore: ["struct.roof_ordinary", "corridor"],
};

/** The summary the sheet prints, worked from the model as it stands. */
export function showcaseSiteSummaryOf(model: ModelState): SiteSummary {
  return siteSummary({
    basis: { modelId: model.modelId, revision: model.revision },
    zoning: evaluateSiteStatistics(model, { parcelId: SITE_SUMMARY_PARCEL }),
    sources: SHOWCASE_SITE_SUMMARY_SOURCES,
    proForma: schematicProForma(model, SHOWCASE_SITE_SUMMARY_PRO_FORMA),
    showAmounts: false,
    // Glazing changes, slab area does not. The two columns should agree on this partial estimate.
    options: siteSummaryOptions(compareDesignOptions(model, {
      options: [DESIGN_OPTIONS[0]],
      metrics: ["carbon"],
      carbon: { source: {
        id: "Illustrative slab area only",
        factors: [{ materialId: "architecture.concrete_slab", kgCo2ePerUnit: 10, per: "m2", source: "Made up" }],
      } },
    })),
  });
}

export function showcaseSiteSummary(model: ModelState): readonly Command[] {
  const summary = showcaseSiteSummaryOf(model);
  return [
    { type: "create_sheet", sheetId: SITE_SUMMARY_SHEET, number: "G-011", name: "SITE SUMMARY", discipline: "general", group: "General", sortOrder: 11 },
    ...siteSummaryNoteCommands(summary, SITE_SUMMARY_SHEET, "g011"),
  ];
}
