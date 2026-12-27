// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * G-927: shaded 3D views print in the colors the 3D editor shows.
 *
 * SR-1 is a rack of four painted panels, red, blue, yellow and charcoal, with
 * a tinted glass screen in front of two of them. The same rack prints three
 * times: in its own colors, in gray (`surfaceColors: "gray"`), and as hidden
 * lines, which take no color. Synthetic, in its own group, shown only on G-927.
 */
const X0 = 372_000;
const Y0 = 350_000;

export const SURFACE_COLORS_GROUP = "group-g927-surface-colors";
export const SURFACE_COLORS_SHEET = "sheet-g927";
export const SURFACE_COLORS_RACK = "g927-rack";
export const SURFACE_COLORS_VIEWS = { material: "view-g927-material", gray: "view-g927-gray", lines: "view-g927-lines" } as const;

const PANELS = [["red", "#c03020"], ["blue", "#2050c0"], ["yellow", "#e8c020"], ["charcoal", "#303438"]] as const;

function sampleRack(): PartTypeDefinition {
  return {
    familyName: "Color sample rack", typeName: "Four panels and a glass screen", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    materials: [
      ...PANELS.map(([word, color]) => ({ id: `part.${word}`, name: `Paint, ${word}`, color, roughness: 0.8, metalness: 0 })),
      { id: "part.screen", name: "Tinted glass", category: "glazing", color: "#7ba9c4", opacity: 0.4, roughness: 0.1, metalness: 0 },
    ],
    geometry: [
      { kind: "box", center: [0, 0, 50], size: [4400, 1600, 100] },
      ...PANELS.map(([word], i): PartTypeDefinition["geometry"][number] => ({ kind: "box", center: [-1575 + i * 1050, 400, 1000], size: [900, 100, 1800], material: `part.${word}` })),
      { kind: "box", center: [-1050, -400, 800], size: [2100, 40, 1400], material: "part.screen" },
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [4400, 1600] }],
    tagFields: ["mark"], source: { kind: "script", key: "showcase-g927" },
  };
}

export function showcaseSurfaceColors(): readonly Command[] {
  return [{ type: "place_part", partId: SURFACE_COLORS_RACK, typeId: "g927-rack-type", partType: sampleRack(), levelId: "L1", position: { x: X0, y: Y0 }, mark: "SR-1" }];
}

/** The three 3D views and sheet G-927. Run after `showcaseSurfaceColors`. */
export function showcaseSurfaceColorsSheet(model: ModelState): readonly Command[] {
  const ids = Object.keys(model.elements).filter((id) => id.startsWith("g927-") && model.elements[id]?.kind !== "part_type");
  const views = [
    { viewId: SURFACE_COLORS_VIEWS.material, name: "Shaded, material colors", props: { visualStyle: "shaded_edges" }, x: 170 },
    { viewId: SURFACE_COLORS_VIEWS.gray, name: "Shaded, gray", props: { visualStyle: "shaded_edges", surfaceColors: "gray" }, x: 400 },
    { viewId: SURFACE_COLORS_VIEWS.lines, name: "Hidden line", props: { visualStyle: "hidden_line" }, x: 630 },
  ] as const;
  return [
    { type: "create_group", groupId: SURFACE_COLORS_GROUP, name: "G-927 Surface colors", description: "A rack of painted panels and glass; shown only on G-927.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: SURFACE_COLORS_GROUP },
    { type: "create_sheet", sheetId: SURFACE_COLORS_SHEET, number: "G-927", name: "SURFACE COLORS IN 3D VIEWS", discipline: "general", group: "Coordination", sortOrder: 927 },
    ...views.flatMap(({ viewId, name, props, x }): Command[] => [
      {
        type: "create_3d_view", viewId, name, lookFrom: "south_west", projection: "orthographic", showCropBox: false,
        cropBox: { center: { x: X0, y: Y0, z: 950 }, halfSize: { x: 2400, y: 1000, z: 1100 }, rotationDeg: 0 },
      },
      { type: "set_view_properties", viewId, props: { scale: 32, discipline: "architecture", groupDisplay: { [SURFACE_COLORS_GROUP]: "show" }, ...props } },
      { type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: SURFACE_COLORS_SHEET, viewId, center: { x, y: 220 } },
    ]),
    {
      type: "create_text_note", itemId: "note-g927-basis", ownerId: SURFACE_COLORS_SHEET, at: { x: 75, y: 365 }, width: 420, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "SURFACE COLORS IN 3D VIEWS", bold: true }] },
        { runs: [{ text: "1. A SHADED, SHADED WITH EDGES OR REALISTIC VIEW PRINTS IN THE COLORS THE 3D EDITOR SHOWS. GLASS IS SEE-THROUGH." }] },
        { runs: [{ text: "2. SURFACE COLORS SET TO GRAY PRINTS EACH SURFACE AS LIGHT OR DARK AS ITS OWN COLOR. SO DOES A BLACK AND WHITE PRINT." }] },
        { runs: [{ text: "3. HIDDEN LINE AND WIREFRAME VIEWS TAKE NO COLOR." }] },
        { runs: [{ text: "4. SR-1 IS A MADE-UP PART THAT BRINGS ITS OWN MATERIALS." }] },
      ],
    },
  ];
}
