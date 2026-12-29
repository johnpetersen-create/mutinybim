// SPDX-License-Identifier: Apache-2.0
import { readSiteGridPolygons, type Command, type ModelState, type ViewProps } from "@permitzip/bim-kernel";

/**
 * C-140: a made-up surveyor's GeoJSON file that gives Parcel B-1 as two lots
 * to consolidate, B-1a and B-1b, plus a drainage easement drawn with a hole.
 * Every feature is read through the saved site grid (EPSG:2283, US survey
 * feet, grid scale 0.99995) on its own: the two lots are read, the easement
 * is turned away with its reason. The figures come from the same read
 * `civil.reviewCadastralParcels` runs (`readSiteGridPolygons`) when the
 * Showcase is built. Nothing is written to the model.
 */
export const CADASTRAL_LOTS_SHEET = "sheet-c140";
export const CADASTRAL_LOTS_VIEW = "view-c140";
export const SHOWCASE_LOTS_FILE = "parcel-b1-lots.geojson";

/** Parcel B-1's grid corners (ftUS), split at one easting into two lots. */
const W = -43.997712;
const E = 255.986688;
const S = -35.998128;
const N = 103.994592;
const SPLIT = 105.994488;
const ring = (corners: readonly (readonly [number, number])[]) => [...corners, corners[0]];

/** The made-up file, the same text the showcase-cadastral-parcels example reads. */
export const SHOWCASE_LOTS_GEOJSON = JSON.stringify({
  type: "FeatureCollection",
  crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::2283" } },
  features: [
    { type: "Feature", properties: { name: "Lot B-1a" }, geometry: { type: "Polygon", coordinates: [ring([[W, S], [SPLIT, S], [SPLIT, N], [W, N]])] } },
    { type: "Feature", properties: { name: "Lot B-1b" }, geometry: { type: "Polygon", coordinates: [ring([[SPLIT, S], [E, S], [E, N], [SPLIT, N]])] } },
    {
      type: "Feature", properties: { name: "Drainage easement" },
      geometry: { type: "Polygon", coordinates: [ring([[W, S], [W + 20, S], [W + 20, S + 20], [W, S + 20]]), ring([[W + 5, S + 5], [W + 5, S + 15], [W + 15, S + 15], [W + 15, S + 5]])] },
    },
  ],
});

const FT = 304.8;

export function showcaseCadastralParcels(model: ModelState, categoryOverrides: NonNullable<ViewProps["categoryOverrides"]>): readonly Command[] {
  const read = readSiteGridPolygons(model, SHOWCASE_LOTS_GEOJSON, { fileName: SHOWCASE_LOTS_FILE, crsCode: "EPSG:2283" });
  if (read.read !== 2 || read.refused !== 1) throw new Error(`Showcase C-140: expected two lots read and the easement turned away, got ${read.read} read and ${read.refused} refused.`);
  const sheetId = CADASTRAL_LOTS_SHEET;
  const note = (id: string, y: number, size: number, paragraphs: readonly { readonly text: string; readonly bold?: boolean }[], x = 45, width = 700): Command => ({
    type: "create_text_note", itemId: "c140-" + id, ownerId: sheetId, at: { x, y }, width,
    textSize: size, paragraphs: paragraphs.map((p) => ({ runs: [{ text: p.text, bold: p.bold === true }] })),
  });
  const ft2 = (m2: number) => (m2 / (FT / 1000) ** 2).toFixed(0);
  const lines = read.parcels.map((p) => ({
    text: p.parcel
      ? `${p.index}. ${p.label ?? "(no name)"}: READ. ${p.parcel.vertices} corners, ${p.parcel.areaM2.toFixed(1)} m² (${ft2(p.parcel.areaM2)} ft²), perimeter ${p.parcel.perimeterM.toFixed(2)} m.`
      : `${p.index}. ${p.label ?? "(no name)"}: TURNED AWAY. ${p.reason ?? ""}`,
  }));
  return [
    {
      type: "create_view", viewId: CADASTRAL_LOTS_VIEW, name: "Parcel B-1 lots from a survey file", viewType: "floor_plan",
      crop: { min: { x: -52 * FT, y: -44 * FT }, max: { x: 264 * FT, y: 112 * FT } },
      props: {
        level: "Level 1", discipline: "civil", scale: 300, showReferenceDisciplines: [], visualStyle: "wireframe", phaseId: "phase-new", phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT), viewDepthMm: 0, showClearanceLabels: false,
        categoryOverrides: { ...categoryOverrides, "arch.stair": { visible: false }, grids: { visible: false }, equipment: { visible: false }, part_marks: { visible: false } },
        civilSite: { mode: "site_plan", maskBuildingInterior: true, showParkingStriping: false, showMetesAndBounds: true, showSweptPath: false, showLegend: false },
      },
    },
    { type: "create_sheet", sheetId, number: "C-140", name: "PARCELS FROM ONE SURVEY FILE", discipline: "civil", group: "Civil", sortOrder: 140 },
    { type: "place_viewport", viewportId: "vp-c140", sheetId, viewId: CADASTRAL_LOTS_VIEW, center: { x: 600, y: 300 }, scale: 300, title: "none" },
    note("title", 42, 6, [{ text: "PARCEL B-1   /   Which lots in the survey file can be read?", bold: true }]),
    note("scope", 62, 3.5, [{ text: `A made-up surveyor's file, ${SHOWCASE_LOTS_FILE}, gives Parcel B-1 as two lots to consolidate and adds a drainage easement. Each feature is read on its own through the site's saved grid: base point, true north, US survey feet and the 0.99995 grid scale. Nothing is reprojected and nothing is written. This is a reference, not a survey.` }]),
    note("result", 100, 3.2, [
      { text: "WHAT THE FILE SAYS", bold: true },
      { text: `Format ${read.format.toUpperCase()}, ${read.crsCode}, ${read.linearUnit}, grid scale ${read.gridScaleFactor}.` },
      { text: `${read.features} features: ${read.read} read, ${read.refused} turned away.` },
      { text: "EACH FEATURE", bold: true },
      ...lines,
      { text: "THE LOTS TOGETHER", bold: true },
      { text: `${read.totalAreaM2.toFixed(1)} m² (${ft2(read.totalAreaM2)} ft²) across the read lots, the area of Parcel B-1 drawn on C-100.` },
    ], 45, 330),
    note("replay", 500, 3.5, [{ text: "Made-up file for the Showcase. Run the showcase-cadastral-parcels example (civil.reviewCadastralParcels) to read the same file from a script. With keepOnLevel it proposes one civil.parcel zone per lot, only when every feature was read, saved only after approval." }]),
  ];
}
