// SPDX-License-Identifier: Apache-2.0
import { readSiteGridPolygon, type Command, type ModelState, type ViewProps } from "@permitzip/bim-kernel";
import { SITE_SUMMARY_PARCEL } from "./showcase-site-summary";

/**
 * C-133: Parcel B-1 read from a made-up surveyor's WKT file in the site's
 * saved grid (EPSG:2283, US survey feet, grid scale 0.99995), placed through
 * the site frame and compared with the parcel C-100 draws. The figures are
 * worked by the same read `civil.reviewCadastralParcel` runs
 * (`readSiteGridPolygon`) when the Showcase is built. The file's north-east
 * corner is 0.02 ft east of the drawn one, so the sheet shows a real gap,
 * inside the 10 mm tolerance. Nothing is written to the parcel.
 */
export const CADASTRAL_SHEET = "sheet-c133";
export const CADASTRAL_VIEW = "view-c133";

/** The made-up survey file, the same text the showcase-cadastral-parcel example reads. */
export const SHOWCASE_PARCEL_WKT =
  "POLYGON ((-43.997712 -35.998128, 255.986688 -35.998128, 256.006688 103.994592, -43.997712 103.994592, -43.997712 -35.998128))";
export const SHOWCASE_PARCEL_FILE = "parcel-b1-survey.wkt";

const FT = 304.8;

export function showcaseCadastralParcel(model: ModelState, categoryOverrides: NonNullable<ViewProps["categoryOverrides"]>): readonly Command[] {
  const read = readSiteGridPolygon(model, SHOWCASE_PARCEL_WKT, { fileName: SHOWCASE_PARCEL_FILE, crsCode: "EPSG:2283", compareZoneId: SITE_SUMMARY_PARCEL });
  const gap = read.comparison;
  if (!gap || gap.class !== "within_tolerance") throw new Error(`Showcase C-133: the survey file should agree with Parcel B-1 within 10 mm, got ${JSON.stringify(gap)}.`);
  const sheetId = CADASTRAL_SHEET;
  const ft = (mm: number) => (mm / FT).toFixed(2);
  const note = (id: string, y: number, size: number, paragraphs: readonly { readonly text: string; readonly bold?: boolean }[], x = 45, width = 700): Command => ({
    type: "create_text_note", itemId: "c133-" + id, ownerId: sheetId, at: { x, y }, width,
    textSize: size, paragraphs: paragraphs.map((p) => ({ runs: [{ text: p.text, bold: p.bold === true }] })),
  });
  const corners = read.model.map((p, i) => {
    const g = read.grid[i] ?? { easting: NaN, northing: NaN };
    const usft = 1_200_000 / 3937;
    return { text: `${i + 1}.  E ${(g.easting / usft).toFixed(3)}  N ${(g.northing / usft).toFixed(3)} ftUS   ->   model x ${ft(p.x)}'  y ${ft(p.y)}'` };
  });
  return [
    {
      type: "create_view", viewId: CADASTRAL_VIEW, name: "Parcel B-1 against the survey file", viewType: "floor_plan",
      crop: { min: { x: -52 * FT, y: -44 * FT }, max: { x: 264 * FT, y: 112 * FT } },
      props: {
        level: "Level 1", discipline: "civil", scale: 300, showReferenceDisciplines: [], visualStyle: "wireframe", phaseId: "phase-new", phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT), viewDepthMm: 0, showClearanceLabels: false,
        categoryOverrides: { ...categoryOverrides, "arch.stair": { visible: false }, grids: { visible: false }, equipment: { visible: false }, part_marks: { visible: false } },
        civilSite: { mode: "site_plan", maskBuildingInterior: true, showParkingStriping: false, showMetesAndBounds: true, showSweptPath: false, showLegend: false },
      },
    },
    { type: "create_sheet", sheetId, number: "C-133", name: "PARCEL FROM A SURVEY FILE", discipline: "civil", group: "Civil", sortOrder: 133 },
    { type: "place_viewport", viewportId: "vp-c133", sheetId, viewId: CADASTRAL_VIEW, center: { x: 600, y: 300 }, scale: 300, title: "none" },
    note("title", 42, 6, [{ text: "PARCEL B-1   /   Does the survey file match the drawn parcel?", bold: true }]),
    note("scope", 62, 3.5, [{ text: `A made-up surveyor's file, ${SHOWCASE_PARCEL_FILE}, gives Parcel B-1 as one WKT polygon in the site's saved grid. It is read through the site frame: base point, true north, US survey feet and the 0.99995 grid scale. Nothing is reprojected and nothing is written. This is a reference, not a survey.` }]),
    note("result", 100, 3.2, [
      { text: "WHAT THE FILE SAYS", bold: true },
      { text: `Format ${read.format.toUpperCase()}, ${read.crsCode}, ${read.linearUnit}, grid scale ${read.gridScaleFactor}.` },
      { text: `${read.vertices} corners. Ground area ${read.areaM2.toFixed(1)} m² (${(read.areaM2 / (FT / 1000) ** 2).toFixed(0)} ft²). Perimeter ${read.perimeterM.toFixed(2)} m.` },
      { text: "CORNERS, FILE GRID TO MODEL", bold: true },
      ...corners,
      { text: "AGAINST THE DRAWN PARCEL (C-100)", bold: true },
      { text: `Farthest corner gap ${gap.maxGapMm.toFixed(1)} mm. Tolerance ${gap.toleranceMm} mm. ${gap.class === "within_tolerance" ? "Within tolerance." : "Outside tolerance."}` },
      { text: "The file's north-east corner sits 0.02 ft east of the drawn corner. The other corners agree." },
    ], 45, 330),
    note("replay", 500, 3.5, [{ text: "Made-up file for the Showcase. Run the showcase-cadastral-parcel example (civil.reviewCadastralParcel) to read the same file from a script. With keepOnLevel the script proposes one civil.parcel zone, saved only after approval." }]),
  ];
}
