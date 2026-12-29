// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, ViewProps } from "@permitzip/bim-kernel";
import { ZONING_ENVELOPE_SHEET_ID, evaluateZoningEnvelope, zoningEnvelopeSheetOptions, type ZoningEnvelopeInput } from "@permitzip/bim-pack-civil";

/**
 * C-117: Parcel B-1's buildable footprint, derived from a setback per parcel
 * edge instead of drawn by hand. The figures are a live calculation block
 * (`civil.zoning_envelope`): each time the sheet draws or prints, it derives
 * the footprint again from the parcel as it is and checks the setback zone
 * C-100 draws against it, so a moved parcel corner or a changed stored
 * setback shows on the sheet. The front and side setbacks are made up and
 * labelled as such. The rear setback is the value stored on the parcel and
 * is left unverified, so the sheet shows the footprint as not checked.
 */
export const ZONING_ENVELOPE_SHEET = "sheet-c117";
export const ZONING_ENVELOPE_VIEW = "view-c117";
export const ZONING_ENVELOPE_BLOCK = "c117-envelope";

const TABLE = "Synthetic C-2 zoning table for the Showcase (made-up figures)";
const FT = 304.8;

/** The same inputs as the zoning-envelope example. Edge 0 is the south (front) edge. */
export const SHOWCASE_ZONING_ENVELOPE_INPUT: ZoningEnvelopeInput = {
  parcelId: "civil-parcel-1",
  display: "imperial",
  edges: ["front", "side", "rear", "side"],
  setbacks: {
    front: { valueMm: 15 * FT, source: TABLE + ", front yard", verified: true },
    side: { valueMm: 10 * FT, source: TABLE + ", side yard", verified: true },
    rear: { fromParcel: true },
  },
};

/** `categoryOverrides`: the C-100 site plan's visibility, so the parcel reads without the buildings' interiors. */
export function showcaseZoningEnvelope(model: ModelState, categoryOverrides: NonNullable<ViewProps["categoryOverrides"]>): readonly Command[] {
  const env = evaluateZoningEnvelope(model, SHOWCASE_ZONING_ENVELOPE_INPUT, { complete: true, holdsAll: () => true });
  if ("refused" in env) throw new Error(`Showcase C-117: ${env.refused}`);
  if (env.state === "blocked" || env.missing.length > 0 || env.drawn?.fit !== "matches") throw new Error(`Showcase C-117: ${[...env.reasons, env.drawn?.message ?? "no drawn setback zone"].join(" ")}`);
  const sheetId = ZONING_ENVELOPE_SHEET;
  const block = zoningEnvelopeSheetOptions(SHOWCASE_ZONING_ENVELOPE_INPUT);
  const note = (id: string, y: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c117-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  return [
    {
      // The parcel and the setback zone drawn on C-100, which the derived footprint is checked against.
      type: "create_view", viewId: ZONING_ENVELOPE_VIEW, name: "Parcel B-1 setbacks", viewType: "floor_plan",
      crop: { min: { x: -52 * FT, y: -44 * FT }, max: { x: 264 * FT, y: 112 * FT } },
      props: {
        level: "Level 1", discipline: "civil", scale: 200, showReferenceDisciplines: [], visualStyle: "wireframe", phaseId: "phase-new", phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT), viewDepthMm: 0, showClearanceLabels: false,
        categoryOverrides: { ...categoryOverrides, "arch.stair": { visible: false }, grids: { visible: false }, equipment: { visible: false }, part_marks: { visible: false } },
        civilSite: { mode: "site_plan", maskBuildingInterior: true, showParkingStriping: false, showMetesAndBounds: false, showSweptPath: false, showLegend: false },
      },
    },
    { type: "create_sheet", sheetId, number: "C-117", name: "BUILDABLE FOOTPRINT FROM SETBACKS", discipline: "civil", group: "Civil", sortOrder: 117 },
    { type: "place_viewport", viewportId: "vp-c117", sheetId, viewId: ZONING_ENVELOPE_VIEW, center: { x: 485, y: 216 }, scale: 200, title: "none" },
    note("title", 42, 6, "PARCEL B-1   /   Where can we build, and is the setback line still right?", true),
    note("scope", 62, 3.5, "Each parcel edge has a role, in outline order from the south-west corner: front, side, rear, side. Each role's setback moves its edges inward. The parcel is convex, so the footprint is exact. The setback zone drawn on C-100 is checked against it."),
    {
      // The edges, their setbacks and sources, the footprint and the drawn zone's fit, worked live from the parcel.
      type: "add_field_block", itemId: ZONING_ENVELOPE_BLOCK, sheetId, at: { x: 45, y: 84 }, textSize: 2.2,
      block: {
        template: "Zoning envelope, Parcel B-1", title: "BUILDABLE FOOTPRINT (LIVE FROM THE PARCEL)",
        subjectId: block.subjectId, calc: { template: ZONING_ENVELOPE_SHEET_ID, options: { ...block.options, display: "model" } },
      },
    },
    note("replay", 500, 3.5, "Made-up figures for the Showcase. The table above is derived again from the parcel each time the sheet draws or prints. Run the zoning-envelope example (civil.zoningEnvelope) to derive the same footprint from a script."),
  ];
}
