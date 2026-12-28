// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { BUILD_GRADING_SURFACE, CIVIL_CLASS, CIVIL_PARAM, STORM_INLET_TYPE } from "@permitzip/bim-pack-civil";

/** Three identical depressions; only the inlet evidence differs. Retain the C-110 yard/open identities. */
export const PONDING_GROUP = "group-c110";
export const PONDING_SHEET = "sheet-c110";
export const PONDING_CASES = [
  { slug: "yard", title: "A  /  No inlet", x: 810_000, paperX: 150, inlet: false, rim: false },
  { slug: "open", title: "B  /  Known inlet rim", x: 850_000, paperX: 380, inlet: true, rim: true },
  { slug: "unknown", title: "C  /  Unknown inlet rim", x: 890_000, paperX: 610, inlet: true, rim: false },
] as const;
export const pondingSurfaceId = (slug: string) => "gs-c110-" + slug;
export const pondingInletId = (slug: string) => "c110-inlet-" + slug;
const Y = 410_000;
const SCALE = 150;

export function showcasePonding(): readonly Command[] {
  const study = (c: typeof PONDING_CASES[number]): Command[] => {
    const id = pondingSurfaceId(c.slug), viewId = "view-" + id;
    // Same surveyed circular rim as the original closed yard: every three degrees,
    // all at 900 mm; the centre is at project zero. An explicit inlet at that zero
    // is the only modeled outlet in B; in C its rim has not been supplied.
    const spotPoints: { xMm: number; yMm: number; elevationMm: number }[] = [{ xMm: c.x, yMm: Y, elevationMm: 0 }];
    for (let i = 0; i < 120; i++) {
      const angle = i * Math.PI / 60;
      spotPoints.push({
        xMm: c.x + 10_000 * Math.cos(angle), yMm: Y + 10_000 * Math.sin(angle), elevationMm: 900,
      });
    }
    const inletId = pondingInletId(c.slug);
    const inletCommands: Command[] = c.inlet ? [
      { type: "place_part", partId: inletId, typeId: "pt-c110-grate",
        ...(c.rim ? { partType: STORM_INLET_TYPE } : {}),
        levelId: "L1", position: { x: c.x, y: Y }, mark: c.rim ? "I-A" : "I-B" },
      { type: "set_element_class", elementIds: [inletId], classId: CIVIL_CLASS.stormInlet },
    ] : [];
    if (c.rim) inletCommands.push({ type: "set_element_values", elementIds: [inletId], values: { [CIVIL_PARAM.rimElevation]: 0 } });
    return [
      commandSchema.parse({
        type: BUILD_GRADING_SURFACE, id, levelId: "L1", name: "C-110 " + c.title, role: "proposed",
        linearUnit: "m", featureLineIds: [], spotPoints,
      }),
      ...inletCommands,
      { type: "assign_elements_to_group", groupId: PONDING_GROUP, ids: [id, ...(c.inlet ? [inletId] : [])] },
      {
        type: "create_view", viewId, name: c.title, viewType: "floor_plan",
        crop: { min: { x: c.x - 12_000, y: Y - 18_000 }, max: { x: c.x + 12_000, y: Y + 12_000 } },
        props: {
          discipline: "civil", level: "Level 1", scale: SCALE, groupDisplay: { [PONDING_GROUP]: "show" },
          civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false, pondingSurfaceId: id },
        },
      },
      { type: "place_viewport", viewportId: "vp-" + id, sheetId: PONDING_SHEET, viewId, center: { x: c.paperX, y: 286 }, scale: SCALE, title: "none" },
      { type: "create_text_note", itemId: "c110-heading-" + c.slug, ownerId: PONDING_SHEET, at: { x: c.paperX - 80, y: 160 }, width: 185, textSize: 4,
        paragraphs: [{ runs: [{ text: c.title.toUpperCase(), bold: true }] }] },
    ];
  };
  const note = (id: string, y: number, text: string, title = false): Command => ({
    type: "create_text_note", itemId: id, ownerId: PONDING_SHEET, at: { x: 45, y }, width: 690, textSize: title ? 6 : 3.6,
    paragraphs: [{ runs: [{ text, bold: title }] }],
  });
  return [
    { type: "create_group", groupId: PONDING_GROUP, name: "C-110 Yard drainage study", defaultVisibility: "hide" },
    { type: "create_sheet", sheetId: PONDING_SHEET, number: "C-110", name: "YARD DRAINAGE", discipline: "civil", group: "Civil", sortOrder: 60 },
    ...PONDING_CASES.flatMap(study),
    note("c110-question", 45, "Where does the yard hold water?", true),
    note("c110-lead", 66, "Identical bowl profiles; only the inlet evidence changes. The shaded footprint, circled spill point and quantities are read live from the proposed TIN."),
    note("c110-check", 495, "Geometric drafting check, not a drainage design. No rainfall, pipe capacity, infiltration, curbs or walls are checked."),
    note("c110-replay", 513, "Missing rim evidence stays unknown. Change the inlet's rim or the surface and reopen this sheet. Run civil-ponding on Showcase for the source diagnostics."),
  ];
}
