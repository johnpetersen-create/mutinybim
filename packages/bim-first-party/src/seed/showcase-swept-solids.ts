// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { CREATE_FEATURE_LINE, IMPORT_LANDXML_SURFACES } from "@permitzip/bim-pack-civil";

// C-111: two fire apparatus paths on a flat pad east of the campus. Each crosses
// the same 6 in wide concrete band. A's stands 6 in above the pavement, B's is flush.
const EAST = 1_000_000;
const LANES = [
  { id: "a", name: "A  /  Curb 6 in up", north: 406_000, topMm: 152.4 },
  { id: "b", name: "B  /  Flush band", north: 394_000, topMm: 0 },
] as const;
const PAVEMENT = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units>
<Surfaces><Surface name="C111 Pavement"><Definition surfType="TIN"><Pnts>
<P id="1">385 980 0</P><P id="2">385 1030 0</P><P id="3">415 1030 0</P><P id="4">415 980 0</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;

export function showcaseSweptSolids(): readonly Command[] {
  const sheetId = "sheet-c111", surfaceId = "gs-c111-pavement", pad = "group-c111";
  const note = (id: string, y: number, text: string, size = 3.5, bold = false): Command => ({
    type: "create_text_note", itemId: "c111-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  return [
    { type: "create_group", groupId: pad, name: "C-111 Pavement", defaultVisibility: "hide" },
    commandSchema.parse({ type: IMPORT_LANDXML_SURFACES, landXml: PAVEMENT, levelId: "L1" }),
    { type: "assign_elements_to_group", ids: [surfaceId], groupId: pad },
    { type: "create_sheet", sheetId, number: "C-111", name: "CURBS ON A VEHICLE PATH", discipline: "civil", group: "Civil", sortOrder: 61 },
    ...LANES.flatMap(({ id, name, north, topMm }, i): Command[] => {
      const groupId = `group-c111-${id}`, viewId = `view-c111-${id}`, path = `fl-c111-${id}`, band = `sweep-c111-${id}`;
      return [
        { type: "create_group", groupId, name: `C-111 ${name}`, defaultVisibility: "hide" },
        commandSchema.parse({
          type: CREATE_FEATURE_LINE, id: path, name, levelId: "L1", role: "swept_path",
          // The grading plan draws the vehicle on a path with a saved terrain check.
          sweptPathTerrain: { surfaceId, maxGradePct: 10 },
          vertices: [EAST, EAST + 18_000].map((xMm) => ({ xMm, yMm: north, relativeToSurfaceId: surfaceId })),
        }),
        {
          type: "create_element", elementId: band, levelId: "L1", kind: "architecture.sweep",
          placement: { kind: "line", start: { x: EAST + 12_000, y: north - 4_000 }, end: { x: EAST + 12_000, y: north + 4_000 } },
          values: {
            "architecture.sweep_section": "0,0;-152.4,0;-152.4,304.8;0,304.8",
            "architecture.base_offset_mm": topMm - 304.8,
            "material.id": "civil.concrete_sidewalk", mark: topMm > 0 ? "Curb" : "Flush band",
          },
        },
        { type: "assign_elements_to_group", ids: [path, band], groupId },
        {
          type: "create_view", viewId, name, viewType: "floor_plan",
          crop: { min: { x: EAST - 14_000, y: north - 5_000 }, max: { x: EAST + 24_000, y: north + 5_000 } },
          props: {
            discipline: "civil", level: "Level 1", scale: 60, groupDisplay: { [groupId]: "show" },
            civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false, showSweptPath: true },
          },
        },
        { type: "place_viewport", viewportId: `vp-c111-${id}`, sheetId, viewId, center: { x: 385, y: 200 + 205 * i }, scale: 60 },
      ];
    }),
    note("title", 42, "Fire apparatus   /   Is anything in the way?", 6, true),
    note("a", 62, "A   /   The curb is a swept solid, not a curb line. It stands 6 in above the pavement, so civil.sweptPath reports a conflict and names it."),
    note("b", 76, "B   /   The same band finishes flush with the pavement. The path is clear of it, and the result counts it as flush."),
    note("method", 530, "The label on each path is its pavement grade check, not the curb check. Heights are measured from the pavement under the vehicle. More than 2 in up is a conflict. Solids 7 ft or more up are counted, not checked."),
    note("replay", 546, "Run civil-swept-solids on Showcase to see what each path was compared with, by kind and count. Synthetic study, not for construction."),
  ];
}
