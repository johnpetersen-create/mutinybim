// SPDX-License-Identifier: Apache-2.0
import {
  partDefinition,
  type BuiltinPartTypeRow,
  type Dim,
  type PartFeature2,
  type PartProfile,
  type PartTypeDefinition,
  type Sketch,
} from "@permitzip/bim-kernel";

/**
 * Editable two-bay, two-shelf-per-bay open cabinet (`builtin:open-shelf-cabinet@1`).
 *
 * Ten named solid rectangular join features (`S1`, `S2`, `T1`, `B1`, `D1`,
 * `F1`–`F4`, `K1`) driven by six instance length parameters (`width`, `height`,
 * `depth`, `stock_thickness`, `back_thickness`, `shelf_setback`) so a drafter
 * can place the cabinet and resize each copy independently in the ordinary
 * Part Inspector without touching TypeScript.
 *
 * Local frame: +x forward (front face at +depth/2, applied back K1 against
 * -depth/2), y across width ([-width/2, +width/2]), z up from base [0, height].
 */
export const OPEN_SHELF_CABINET_TYPE_ID = "builtin:open-shelf-cabinet@1" as const;

const BOARD_MATERIAL = "architecture.wood_oak";
const BACK_MATERIAL = "architecture.wood_oak";

interface BoardSpec {
  readonly id: string;
  readonly name: string;
  readonly x0: Dim;
  readonly x1: Dim;
  readonly y0: Dim;
  readonly y1: Dim;
  readonly z0: Dim;
  readonly z1: Dim;
  /** Default corner coordinates in mm (matching default 1200 W × 900 H × 350 D, 18 stock, 6 back, 10 setback). */
  readonly drawn: readonly [x0: number, x1: number, y0: number, y1: number];
  readonly material: string;
}

const f = (formula: string): Dim => ({ formula });

const BOARDS: readonly BoardSpec[] = [
  {
    id: "S1",
    name: "Left side panel",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2"),
    y0: f("-width / 2"),
    y1: f("-width / 2 + stock_thickness"),
    z0: 0,
    z1: { param: "height" },
    drawn: [-169, 175, -600, -582],
    material: BOARD_MATERIAL,
  },
  {
    id: "S2",
    name: "Right side panel",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2"),
    y0: f("width / 2 - stock_thickness"),
    y1: f("width / 2"),
    z0: 0,
    z1: { param: "height" },
    drawn: [-169, 175, 582, 600],
    material: BOARD_MATERIAL,
  },
  {
    id: "B1",
    name: "Bottom panel",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2"),
    y0: f("-width / 2 + stock_thickness"),
    y1: f("width / 2 - stock_thickness"),
    z0: 0,
    z1: { param: "stock_thickness" },
    drawn: [-169, 175, -582, 582],
    material: BOARD_MATERIAL,
  },
  {
    id: "T1",
    name: "Top panel",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2"),
    y0: f("-width / 2 + stock_thickness"),
    y1: f("width / 2 - stock_thickness"),
    z0: f("height - stock_thickness"),
    z1: { param: "height" },
    drawn: [-169, 175, -582, 582],
    material: BOARD_MATERIAL,
  },
  {
    id: "D1",
    name: "Center divider",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2"),
    y0: f("-stock_thickness / 2"),
    y1: f("stock_thickness / 2"),
    z0: { param: "stock_thickness" },
    z1: f("height - stock_thickness"),
    drawn: [-169, 175, -9, 9],
    material: BOARD_MATERIAL,
  },
  {
    id: "F1",
    name: "Left lower shelf",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2 - shelf_setback"),
    y0: f("-width / 2 + stock_thickness"),
    y1: f("-stock_thickness / 2"),
    z0: f("stock_thickness + opening_height"),
    z1: f("2 * stock_thickness + opening_height"),
    drawn: [-169, 165, -582, -9],
    material: BOARD_MATERIAL,
  },
  {
    id: "F2",
    name: "Left upper shelf",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2 - shelf_setback"),
    y0: f("-width / 2 + stock_thickness"),
    y1: f("-stock_thickness / 2"),
    z0: f("2 * stock_thickness + 2 * opening_height"),
    z1: f("3 * stock_thickness + 2 * opening_height"),
    drawn: [-169, 165, -582, -9],
    material: BOARD_MATERIAL,
  },
  {
    id: "F3",
    name: "Right lower shelf",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2 - shelf_setback"),
    y0: f("stock_thickness / 2"),
    y1: f("width / 2 - stock_thickness"),
    z0: f("stock_thickness + opening_height"),
    z1: f("2 * stock_thickness + opening_height"),
    drawn: [-169, 165, 9, 582],
    material: BOARD_MATERIAL,
  },
  {
    id: "F4",
    name: "Right upper shelf",
    x0: f("-depth / 2 + back_thickness"),
    x1: f("depth / 2 - shelf_setback"),
    y0: f("stock_thickness / 2"),
    y1: f("width / 2 - stock_thickness"),
    z0: f("2 * stock_thickness + 2 * opening_height"),
    z1: f("3 * stock_thickness + 2 * opening_height"),
    drawn: [-169, 165, 9, 582],
    material: BOARD_MATERIAL,
  },
  {
    id: "K1",
    name: "Applied back panel",
    x0: f("-depth / 2"),
    x1: f("-depth / 2 + back_thickness"),
    y0: f("-width / 2"),
    y1: f("width / 2"),
    z0: 0,
    z1: { param: "height" },
    drawn: [-175, -169, -600, 600],
    material: BACK_MATERIAL,
  },
];

function buildCabinetDefinition(): PartTypeDefinition {
  const sketches: Sketch[] = [];
  const profiles: PartProfile[] = [];
  const features: PartFeature2[] = [];

  for (const board of BOARDS) {
    const skId = `sk_${board.id}`;
    const prId = `pr_${board.id}`;
    const [dx0, dx1, dy0, dy1] = board.drawn;
    const p1 = `${skId}p1`;
    const p2 = `${skId}p2`;
    const p3 = `${skId}p3`;
    const p4 = `${skId}p4`;
    const e1 = `${skId}e1`;
    const e2 = `${skId}e2`;
    const e3 = `${skId}e3`;
    const e4 = `${skId}e4`;
    sketches.push({
      id: skId,
      name: board.name,
      plane: "base",
      points: [
        { id: p1, u: dx0, v: dy0 },
        { id: p2, u: dx1, v: dy0 },
        { id: p3, u: dx1, v: dy1 },
        { id: p4, u: dx0, v: dy1 },
      ],
      entities: [
        { kind: "line", id: e1, a: p1, b: p2 },
        { kind: "line", id: e2, a: p2, b: p3 },
        { kind: "line", id: e3, a: p3, b: p4 },
        { kind: "line", id: e4, a: p4, b: p1 },
      ],
      constraints: [
        { kind: "fix", point: p1, u: board.x0, v: board.y0 },
        { kind: "fix", point: p2, u: board.x1, v: board.y0 },
        { kind: "fix", point: p3, u: board.x1, v: board.y1 },
        { kind: "fix", point: p4, u: board.x0, v: board.y1 },
      ],
    });
    profiles.push({
      id: prId,
      name: `${board.name} profile`,
      sketch: skId,
      outer: { edges: [e1, e2, e3, e4] },
    });
    features.push({
      kind: "extrude",
      id: board.id,
      name: board.name,
      operation: "join",
      profile: prId,
      start: board.z0,
      end: board.z1,
      material: board.material,
    });
  }

  return partDefinition("Open-shelf cabinet", {
    typeName: "Two-bay open shelf",
    category: "generic",
    description: "Editable two-bay open-shelf cabinet with ten named board solids (S1, S2, T1, B1, D1, F1–F4, K1) driven by instance parameters.",
    hosting: "floor",
    typeParams: [],
    typeValues: {},
    instanceParams: [
      { name: "width", label: "Width", kind: "length", unit: "mm", min: 1, default: 1200 },
      { name: "height", label: "Height", kind: "length", unit: "mm", min: 1, default: 900 },
      { name: "depth", label: "Overall depth", kind: "length", unit: "mm", min: 1, default: 350 },
      { name: "stock_thickness", label: "Stock thickness", kind: "length", unit: "mm", min: 1, default: 18 },
      { name: "back_thickness", label: "Back thickness", kind: "length", unit: "mm", min: 1, default: 6 },
      { name: "opening_height", label: "Clear shelf opening", kind: "length", unit: "mm", formula: "(height - 4 * stock_thickness) / 3", min: 0.001 },
      { name: "shelf_setback", label: "Shelf front setback", kind: "length", unit: "mm", min: 0, default: 10 },
    ],
    connectors: [],
    geometry: [],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "casework-1" },
    model: {
      schema: 2,
      id: "open_shelf_cabinet",
      referencePlanes: [],
      sketches,
      profiles,
      features,
      symbols: [],
      planDisplay: "model",
      types: [],
    },
  });
}

let cachedDefinition: PartTypeDefinition | undefined;

export const OPEN_SHELF_CABINET_PART_TYPE_ROW: BuiltinPartTypeRow = {
  entry: {
    id: OPEN_SHELF_CABINET_TYPE_ID,
    get definition(): PartTypeDefinition {
      return (cachedDefinition ??= buildCabinetDefinition());
    },
  },
};
