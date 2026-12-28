// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { IMPORT_STREET_REFERENCE, STREET_REFERENCE_SHEET_ID } from "@permitzip/bim-pack-civil";

/**
 * C-114: streets around the site, brought in from a map export as reference linework. The export is made up, in
 * the form OpenStreetMap gives, because the Showcase is no real place's neighborhood. The plan prints the streets
 * with their credit, and the live table (`civil.street_reference`) lists the source, what was left out and each
 * street by its number in the source.
 */
export const STREET_REFERENCE = "streets-around-site";
export const STREET_REFERENCE_SHEET_NUMBER = "C-114";
const SHEET = "sheet-c114";
const PLAN = "view-c114-plan";
const RADIUS_MM = 1100 * 304.8;

/** The site stands at 37.5407, -77.436, north of these streets. Every street is made up. */
const way = (number: number, highway: string, name: string | null, coordinates: readonly (readonly [number, number])[]) => ({
  type: "Feature", id: `way/${number}`, properties: { highway, ...(name ? { name } : {}) }, geometry: { type: "LineString", coordinates },
});
const EXPORT = JSON.stringify({
  type: "FeatureCollection",
  features: [
    way(9001, "primary", "Showcase Avenue", [[-77.4405, 37.5394], [-77.4362, 37.5394], [-77.4315, 37.5397]]),
    way(9002, "secondary", "Sample Road", [[-77.4379, 37.537], [-77.4379, 37.5394]]),
    way(9003, "residential", "Example Street", [[-77.4379, 37.538], [-77.4352, 37.538], [-77.4338, 37.5382]]),
    way(9004, "service", null, [[-77.4343, 37.5381], [-77.4343, 37.5395]]),
    way(9005, "proposed", "Future Way", [[-77.4365, 37.538], [-77.4365, 37.5394]]),
    way(9006, "residential", "Far Lane", [[-77.45, 37.55], [-77.449, 37.551]]),
  ],
});

export function showcaseStreetReference(): readonly Command[] {
  return [
    commandSchema.parse({
      type: IMPORT_STREET_REFERENCE, id: STREET_REFERENCE, name: "Streets around the site", geoJson: EXPORT, radiusMm: RADIUS_MM, levelId: "L1",
      source: { attribution: "Sample streets, made up for the Showcase", license: "Apache-2.0", extractedOn: "2026-12-01" },
    }),
    {
      type: "create_view", viewId: PLAN, name: "Streets south of the site", viewType: "floor_plan",
      crop: { min: { x: -1.08 * RADIUS_MM, y: -1.14 * RADIUS_MM }, max: { x: 1.08 * RADIUS_MM, y: -0.2 * RADIUS_MM } },
      props: {
        level: "Level 1", scale: 4800, discipline: "civil",
        hiddenCategories: ["tags", "dimensions", "opening_tags", "run_labels", "part_marks", "space_labels", "explicit_tags", "grids", "rooms", "doors_windows", "duct", "duct_fitting", "pipe", "air_terminal", "equipment", "insulation", "electrical_devices", "lighting_fixtures", "electrical_equipment"],
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: STREET_REFERENCE_SHEET_NUMBER, name: "STREETS AROUND THE SITE", discipline: "civil", group: "Civil", sortOrder: 114, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c114-plan", sheetId: SHEET, viewId: PLAN, center: { x: 98, y: 62 } },
    {
      type: "add_field_block", itemId: "c114-streets", sheetId: SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Street reference", title: "STREET REFERENCE", calc: { template: STREET_REFERENCE_SHEET_ID, options: { referenceId: STREET_REFERENCE } } },
    },
    {
      type: "create_text_note", itemId: "note-c114", ownerId: SHEET, at: { x: 22, y: 128 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "STREETS FROM A MAP EXPORT", bold: true }] },
        { runs: [{ text: "The dashed streets are someone else's map, laid out from the site's latitude and longitude. They have no widths or elevations, a grading surface can't use them, and an IFC file leaves them out." }] },
        { runs: [{ text: "Use a survey for design. Move the site and the table says the streets are out of date." }] },
        { runs: [{ text: "Every street here is made up. Run the example street-reference, or call civil.importStreetReference(ctx, spec)." }] },
      ],
    },
  ];
}
