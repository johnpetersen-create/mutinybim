// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, ViewProps } from "@permitzip/bim-kernel";
import { SITE_YIELD_SHEET_ID, evaluateSiteYield, siteYieldSheetOptions, type SiteYieldInput } from "@permitzip/bim-pack-civil";

/**
 * C-118: the site yield of Parcel B-1, from the parcel and setback zone the
 * C-100 site plan draws. The figures are a live calculation block
 * (`civil.site_yield_study`): each time the sheet draws or prints, it works
 * the same read `civil.yieldStudy` runs on the model as it is, so an edit to
 * the parcel, its stored FAR or the setback envelope (or an undo) shows on
 * the sheet. The controls are made up and labelled as such. The FAR is the
 * value stored on the parcel and is left unverified, so the sheet shows the
 * study as not checked, with its figures, as the read reports it.
 */
export const SITE_YIELD_SHEET = "sheet-c118";
export const SITE_YIELD_VIEW = "view-c118";
export const SITE_YIELD_BLOCK = "c118-yield";

const TABLE = "Synthetic C-2 zoning table for the Showcase (made-up figures)";
const FT = 304.8;

/** The same inputs as the site-yield-study example. */
export const SHOWCASE_SITE_YIELD_INPUT: SiteYieldInput = {
  parcelId: "civil-parcel-1",
  display: "imperial",
  controls: {
    maxHeightMm: { value: 65 * FT, source: TABLE + ", maximum height", verified: true },
    maxFar: { fromParcel: true },
    maxCoveragePct: { value: 60, source: TABLE + ", maximum lot coverage", verified: true },
  },
  floorToFloor: { groundMm: 15 * FT, typicalMm: 10.5 * FT },
  efficiency: 0.82,
  unitSizeMm2: 850 * FT * FT,
  parkingPerUnit: 1,
  basis: "Showcase test-fit assumptions (made up)",
};

/** `categoryOverrides`: the C-100 site plan's visibility, so the parcel reads without the buildings' interiors. */
export function showcaseSiteYield(model: ModelState, categoryOverrides: NonNullable<ViewProps["categoryOverrides"]>): readonly Command[] {
  const study = evaluateSiteYield(model, SHOWCASE_SITE_YIELD_INPUT, { complete: true, holdsAll: () => true });
  if ("refused" in study) throw new Error(`Showcase C-118: ${study.refused}`);
  if (study.state === "blocked" || study.missing.length > 0) throw new Error(`Showcase C-118: ${study.reasons.join(" ")}`);
  const sheetId = SITE_YIELD_SHEET;
  const yieldBlock = siteYieldSheetOptions(SHOWCASE_SITE_YIELD_INPUT);
  const note = (id: string, y: number, size: number, paragraphs: readonly { readonly text: string; readonly bold?: boolean }[]): Command => ({
    type: "create_text_note", itemId: "c118-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: paragraphs.map((p) => ({ runs: [{ text: p.text, bold: p.bold === true }] })),
  });
  return [
    {
      // The parcel and the setback envelope the study reads, as the C-100 site plan draws them.
      type: "create_view", viewId: SITE_YIELD_VIEW, name: "Parcel B-1 buildable footprint", viewType: "floor_plan",
      crop: { min: { x: -52 * FT, y: -44 * FT }, max: { x: 264 * FT, y: 112 * FT } },
      props: {
        level: "Level 1", discipline: "civil", scale: 200, showReferenceDisciplines: [], visualStyle: "wireframe", phaseId: "phase-new", phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT), viewDepthMm: 0, showClearanceLabels: false,
        // Only the parcel, its setback envelope and the building outlines: no grids, equipment or marks.
        categoryOverrides: { ...categoryOverrides, "arch.stair": { visible: false }, grids: { visible: false }, equipment: { visible: false }, part_marks: { visible: false } },
        civilSite: { mode: "site_plan", maskBuildingInterior: true, showParkingStriping: false, showMetesAndBounds: false, showSweptPath: false, showLegend: false },
      },
    },
    { type: "create_sheet", sheetId, number: "C-118", name: "SITE YIELD STUDY", discipline: "civil", group: "Civil", sortOrder: 59 },
    { type: "place_viewport", viewportId: "vp-c118", sheetId, viewId: SITE_YIELD_VIEW, center: { x: 485, y: 216 }, scale: 200, title: "none" },
    note("title", 42, 6, [{ text: "PARCEL B-1   /   How much can this lot hold?", bold: true }]),
    note("scope", 62, 3.5, [{ text: "The most floor area, homes and stalls the zoning envelope allows, before any massing. The buildable footprint is the C-100 setback envelope. Existing buildings are not counted. Nothing is assumed: each control below is stated with its source." }]),
    {
      // The controls, every step with its source, the binding control and the result, worked live from the model.
      type: "add_field_block", itemId: SITE_YIELD_BLOCK, sheetId, at: { x: 45, y: 84 }, textSize: 2.2,
      block: {
        template: "Site yield study, Parcel B-1", title: "YIELD, STEP BY STEP (LIVE FROM THE PARCEL AND SETBACK ZONE)",
        subjectId: yieldBlock.subjectId, calc: { template: SITE_YIELD_SHEET_ID, options: { ...yieldBlock.options, display: "model" } },
      },
    },
    note("replay", 500, 3.5, [{ text: "Made-up figures for the Showcase. The table above is worked again from the parcel each time the sheet draws or prints. Run the site-yield-study example (civil.yieldStudy) to work the same study from a script, in imperial or metric." }]),
  ];
}
