// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, ViewProps } from "@permitzip/bim-kernel";
import {
  ZONING_ENVELOPE_SHEET_ID,
  evaluateZoningCheck,
  evaluateZoningEnvelope,
  zoningEnvelopeSheetOptions,
  type ZoningEnvelopeInput,
} from "@permitzip/bim-pack-civil";

/**
 * C-117: Parcel B-1's buildable envelope, 3D height cap, typed zoning controls,
 * and live massing check derived from the parcel outline and modeled buildings.
 *
 * The figures are a live calculation block (`civil.zoning_envelope` with
 * `checkMassing: true`): each time the sheet draws or prints, it derives the
 * footprint and 3D envelope again from the parcel as it is, checks the setback
 * zone C-100 draws against it, and checks the modeled buildings' footprint,
 * height, lot coverage, and FAR against the derived envelope. The plan viewport
 * draws the live derived buildable envelope overlay directly over Parcel B-1.
 *
 * Front/side setbacks, height cap (35 ft above grade), lot coverage (45%), and
 * FAR (stored on parcel) are made-up Showcase controls marked verified; the
 * rear setback is read from the parcel and left unverified so the sheet
 * honestly stays NOT CHECKED (UNVERIFIED).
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
  heightCap: { valueMm: 35 * FT, basis: "grade", source: TABLE + ", max height", verified: true },
  maxLotCoverage: { value: 45, source: TABLE + ", max lot coverage", verified: true },
  maxFar: { fromParcel: true, source: TABLE + ", max FAR (stored on parcel)", verified: true },
};

/** `categoryOverrides`: the C-100 site plan's visibility, so the parcel reads without the buildings' interiors. */
export function showcaseZoningEnvelope(model: ModelState, categoryOverrides: NonNullable<ViewProps["categoryOverrides"]>): readonly Command[] {
  const env = evaluateZoningEnvelope(model, SHOWCASE_ZONING_ENVELOPE_INPUT, { complete: true, holdsAll: () => true });
  if ("refused" in env) throw new Error(`Showcase C-117: ${env.refused}`);
  if (env.state === "blocked" || env.missing.length > 0 || env.drawn?.fit !== "matches") {
    throw new Error(`Showcase C-117: ${[...env.reasons, env.drawn?.message ?? "no drawn setback zone"].join(" ")}`);
  }
  const check = evaluateZoningCheck(model, SHOWCASE_ZONING_ENVELOPE_INPUT, { complete: true, holdsAll: () => true });
  if ("refused" in check) throw new Error(`Showcase C-117 check: ${check.refused}`);
  if (check.overall === "blocked") throw new Error(`Showcase C-117 check blocked: ${check.reasons.join(" ")}`);

  const sheetId = ZONING_ENVELOPE_SHEET;
  const block = zoningEnvelopeSheetOptions({ ...SHOWCASE_ZONING_ENVELOPE_INPUT, checkMassing: true });
  const note = (id: string, y: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c117-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  return [
    {
      // The parcel, buildings, and live derived buildable envelope overlay.
      type: "create_view", viewId: ZONING_ENVELOPE_VIEW, name: "Parcel B-1 setbacks", viewType: "floor_plan",
      crop: { min: { x: -56 * FT, y: -48 * FT }, max: { x: 268 * FT, y: 118 * FT } },
      props: {
        level: "Level 1", discipline: "civil", scale: 200, showReferenceDisciplines: [], visualStyle: "wireframe", phaseId: "phase-new", phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT), viewDepthMm: 0, showClearanceLabels: false,
        categoryOverrides: { ...categoryOverrides, "arch.stair": { visible: false }, grids: { visible: false }, equipment: { visible: false }, part_marks: { visible: false } },
        civilSite: {
          mode: "site_plan",
          maskBuildingInterior: true,
          showParkingStriping: false,
          showMetesAndBounds: false,
          showSweptPath: false,
          showLegend: false,
          zoningEnvelope: {
            parcelId: SHOWCASE_ZONING_ENVELOPE_INPUT.parcelId,
            edges: SHOWCASE_ZONING_ENVELOPE_INPUT.edges ?? [],
            setbacks: SHOWCASE_ZONING_ENVELOPE_INPUT.setbacks ?? {},
            heightCap: SHOWCASE_ZONING_ENVELOPE_INPUT.heightCap,
            showEdgeLabels: true,
          },
        },
      },
    },
    { type: "create_sheet", sheetId, number: "C-117", name: "ZONING ENVELOPE & MASSING CHECK", discipline: "civil", group: "Civil", sortOrder: 117 },
    { type: "place_viewport", viewportId: "vp-c117", sheetId, viewId: ZONING_ENVELOPE_VIEW, center: { x: 520, y: 224 }, scale: 200, title: "none" },
    note("title", 40, 5.8, "PARCEL B-1   /   Derived buildable envelope, 3D height cap, and live massing check", true),
    note("scope", 58, 3.2, "Each parcel edge is offset inward by its setback to derive the buildable footprint and extruded to the 35 ft height cap (grade). Modeled buildings are checked live against the derived footprint, height cap, lot coverage, and FAR; the unverified rear setback keeps the envelope NOT CHECKED."),
    {
      // Live zoning envelope, typed controls, and massing check worked from the parcel and modeled buildings.
      type: "add_field_block", itemId: ZONING_ENVELOPE_BLOCK, sheetId, at: { x: 42, y: 78 }, textSize: 2.0,
      block: {
        template: "Zoning envelope, Parcel B-1", title: "BUILDABLE FOOTPRINT (LIVE FROM THE PARCEL)",
        subjectId: block.subjectId, calc: { template: ZONING_ENVELOPE_SHEET_ID, options: { ...block.options, display: "model" } },
      },
    },
    note("replay", 522, 3.2, "Made-up figures for the Showcase. Both the envelope overlay and controls table derive live from the parcel and buildings each time the sheet draws or prints. Run the zoning-envelope example (civil.zoningEnvelope & civil.checkZoning) from a script."),
  ];
}
