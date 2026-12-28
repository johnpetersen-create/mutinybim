// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, PartTypeDefinition, Sketch } from "@permitzip/bim-kernel";

/**
 * G-920: shaded 3D views fill every face in the right order.
 *
 * What is nearer covers what is farther, whatever the sizes of the faces:
 *
 * - A floor 12 x 8 m with three equipment mats lying on it, MT-1 to MT-3. The
 *   floor reaches both nearer and farther than each mat, so no
 *   one distance per face puts the two in order.
 * - BR-1: two braces crossed in an X, modeled as passing through each other.
 *   Each is in front of the other on its own side of the crossing.
 *
 * The sheet shows them shaded with edges from the south-west and the
 * north-east. Synthetic, in its own group, shown only on G-920.
 */
// Beside the A-1097 pavilion, clear of the independent G-909 to G-911
// parts. Their placement checks look for a building within 200 ft.
const X0 = 488_000;
const Y0 = 580_000;
const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });

export const SHADED_ORDER_GROUP = "group-g920-shaded-order";
export const SHADED_ORDER_SHEET = "sheet-g920";
export const SHADED_ORDER_FLOOR = "g920-floor";
export const SHADED_ORDER_VIEWS = ["view-g920-south-west", "view-g920-north-east"] as const;

const SOURCE = { kind: "script", key: "showcase-g920" } as const;

function equipmentMat(length: number, width: number, height: number): PartTypeDefinition {
  const profile: [number, number][] = [[-length / 2, -width / 2], [length / 2, -width / 2], [length / 2, width / 2], [-length / 2, width / 2]];
  return {
    familyName: "Equipment mat", typeName: `${length} x ${width} mm`, category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [{ kind: "extrusion", profile, z: 0, height }],
    symbol: [{ kind: "polyline", points: profile, closed: true }],
    tagFields: ["mark"], source: SOURCE,
  };
}

/** Two flat bars, 200 mm deep and 60 mm thick, rising opposite ways across a 3 m bay in the same upright plane. */
function crossedBraces(): PartTypeDefinition {
  const bar = (id: string, from: number, to: number): Sketch => {
    const corners: [number, number][] = [[-1500, from], [1500, to], [1500, to + 200], [-1500, from + 200]];
    return {
      id, name: id, plane: "center_fb",
      points: corners.map(([u, v], i) => ({ id: `p${i + 1}`, u, v })),
      entities: corners.map((_, i) => ({ kind: "line", id: `e${i + 1}`, a: `p${i + 1}`, b: `p${((i + 1) % 4) + 1}` })),
      constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `p${i + 1}`, u, v })),
    };
  };
  return {
    familyName: "Crossed braces", typeName: "3 m bay", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: SOURCE,
    model: {
      schema: 2, id: "crossed-braces", planDisplay: "model", symbols: [], types: [], referencePlanes: [],
      sketches: [bar("rising", 0, 1800), bar("falling", 1800, 0)],
      profiles: ["rising", "falling"].map((id) => ({ id, name: id, sketch: id, outer: { edges: ["e1", "e2", "e3", "e4"] } })),
      // One runs 60 mm nearer at its middle than the other: they overlap by half their thickness.
      features: [
        { kind: "extrude", id: "rising-bar", name: "Rising bar", operation: "join", profile: "rising", start: -30, end: 30 },
        { kind: "extrude", id: "falling-bar", name: "Falling bar", operation: "join", profile: "falling", start: 0, end: 60 },
      ],
    },
  };
}

/** The floor, its three mats and the crossed braces. */
export function showcaseShadedOrder(): readonly Command[] {
  const mat = equipmentMat(4000, 2400, 50);
  const mats = [[-3600, -1800, 0], [-3600, 1800, 0], [1200, 1200, 90]] as const;
  return [
    {
      type: "create_element", elementId: SHADED_ORDER_FLOOR, levelId: "L1", kind: "slab", label: "G-920 floor", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: [at(-6000, -4000), at(6000, -4000), at(6000, 4000), at(-6000, 4000)] },
    },
    ...mats.map(([x, y, rotationDeg], i): Command => ({
      type: "place_part", partId: `g920-mat-${i + 1}`, typeId: "g920-mat-type", ...(i === 0 ? { partType: mat } : {}), levelId: "L1", position: at(x, y), rotationDeg, mark: `MT-${i + 1}`,
    })),
    { type: "place_part", partId: "g920-braces", typeId: "g920-braces-type", partType: crossedBraces(), levelId: "L1", position: at(4400, 0), rotationDeg: 90, mark: "BR-1" },
  ];
}

/** The two 3D views and sheet G-920. Run after `showcaseShadedOrder`. */
export function showcaseShadedOrderSheet(model: ModelState): readonly Command[] {
  const ids = Object.keys(model.elements).filter((id) => id.startsWith("g920-") && model.elements[id]?.kind !== "part_type");
  const views = [
    { viewId: SHADED_ORDER_VIEWS[0], name: "Mats and braces from the south-west", lookFrom: "south_west", center: { x: 230, y: 220 } },
    { viewId: SHADED_ORDER_VIEWS[1], name: "Mats and braces from the north-east", lookFrom: "north_east", center: { x: 580, y: 220 } },
  ] as const;
  return [
    { type: "create_group", groupId: SHADED_ORDER_GROUP, name: "G-920 Shaded order", description: "Mats on a floor and crossed braces; shown only on G-920.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: SHADED_ORDER_GROUP },
    { type: "create_sheet", sheetId: SHADED_ORDER_SHEET, number: "G-920", name: "SHADED 3D VIEWS", discipline: "general", group: "Coordination", sortOrder: 920 },
    ...views.flatMap(({ viewId, name, lookFrom, center }): Command[] => [
      {
        type: "create_3d_view", viewId, name, lookFrom, projection: "orthographic", showCropBox: false,
        cropBox: { center: { ...at(0, 0), z: 1100 }, halfSize: { x: 6300, y: 4300, z: 1200 }, rotationDeg: 0 },
      },
      { type: "set_view_properties", viewId, props: { scale: 48, discipline: "architecture", visualStyle: "shaded_edges", groupDisplay: { [SHADED_ORDER_GROUP]: "show" } } },
      { type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: SHADED_ORDER_SHEET, viewId, center },
    ]),
    {
      type: "create_text_note", itemId: "note-g920-basis", ownerId: SHADED_ORDER_SHEET, at: { x: 75, y: 365 }, width: 420, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "SHADED 3D VIEWS", bold: true }] },
        { runs: [{ text: "1. MT-1 TO MT-3 LIE ON THE FLOOR. THE FLOOR REACHES NEARER AND FARTHER THAN EACH MAT, AND EVERY MAT STILL SHOWS WHOLE." }] },
        { runs: [{ text: "2. BR-1'S TWO BARS PASS THROUGH EACH OTHER. EACH SHOWS WHERE IT IS THE NEARER ONE." }] },
        { runs: [{ text: "3. SCREEN, PDF AND PART PREVIEWS USE ONE RULE: WHERE TWO FACES OVERLAP, THE NEARER ONE COVERS." }] },
        { runs: [{ text: "4. SYNTHETIC DEMONSTRATION PARTS, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
