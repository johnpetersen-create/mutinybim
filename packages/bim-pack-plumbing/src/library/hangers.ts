// SPDX-License-Identifier: Apache-2.0
import type { Dim, LibraryEntry, ParamDef, PartTypeDefinition } from "@permitzip/bim-kernel";

type GeometryPrimitive = PartTypeDefinition["geometry"][number];

/**
 * Generic hangers with their own threaded rods. Each stands on the centreline
 * (clevis) or bearing line (strut) of what it carries, and every rod is a
 * vertical cylinder from `rod_base` up `rod_length`, so the anchor point read
 * finds the hole above it. The rod length belongs to each placed hanger.
 *
 * Shapes are generic, not a maker's product. Rod diameter, spacing, load
 * rating and the anchor above are the designer's to choose: nothing here
 * checks capacity.
 */
const IN = 25.4;
export const ROD_LENGTH_PARAM = "rod_length";
export const ROD_BASE_PARAM = "rod_base";
const steel = "plumbing_gas.black_steel";

const length = (name: string, label: string, more: Partial<ParamDef> = {}): ParamDef => ({ name, label, kind: "length", unit: "mm", ...more } as ParamDef);
const f = (formula: string): Dim => ({ formula });

const ROD_LENGTH: ParamDef = length(ROD_LENGTH_PARAM, "Rod length", { min: 50, max: 6000, default: 600 });
const ROD_TYPE_PARAMS: readonly ParamDef[] = [
  length("rod_diameter", "Rod diameter", { min: 6, max: 38 }),
  length(ROD_BASE_PARAM, "Bottom of rod above the bearing point"),
  { name: "anchor_type", label: "Anchor type", kind: "text" },
  length("anchor_embedment", "Anchor embedment", { min: 0 }),
];

function rod(x: Dim): GeometryPrimitive {
  return {
    kind: "cylinder", center: [x, 0, f("rod_base + rod_length / 2")], radius: f("rod_diameter / 2"), height: { param: ROD_LENGTH_PARAM },
    axis: "z", material: steel, support: true,
  };
}
/** Drawn square: a round nut would read as a second rod. */
function nut(x: Dim, z: Dim): GeometryPrimitive {
  return { kind: "box", center: [x, 0, z], size: [f("rod_diameter * 1.6"), f("rod_diameter * 1.6"), 9], material: steel, support: true };
}

function hanger(slug: string, version: string, d: Pick<PartTypeDefinition, "familyName" | "typeName" | "description" | "geometry" | "symbol"> & { readonly params: readonly ParamDef[]; readonly values: Readonly<Record<string, number>> }): LibraryEntry {
  const { params, values, ...rest } = d;
  return {
    id: `builtin:hanger-${slug}@1`,
    hosting: "suspended",
    definition: {
      ...rest, category: "pipe_accessory",
      typeParams: [...params, ...ROD_TYPE_PARAMS, { name: "accessory_role", label: "Accessory role", kind: "text" }, { name: "material_id", label: "Material", kind: "text" }],
      typeValues: { ...values, accessory_role: "pipe_hanger", material_id: steel },
      instanceParams: [ROD_LENGTH],
      connectors: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: version },
    },
  };
}

/** Nominal pipe sizes the clevis comes in, with the pipe's outside diameter, in. */
const CLEVIS = [[1, 1.315], [2, 2.375], [3, 3.5], [4, 4.5], [6, 6.625]] as const;
const TRAPEZE = [18, 24, 36] as const;

export function pipeHangers(version: string): LibraryEntry[] {
  const clevis = CLEVIS.map(([nominal, od]) => hanger(`clevis-${nominal}`, version, {
    familyName: "Pipe hanger, clevis", typeName: `${nominal}" pipe`,
    description: "Generic clevis with one threaded rod. Stands on the pipe's centreline. Capacity, rod size and the anchor aren't checked.",
    params: [length("pipe_od", "Pipe outside diameter", { min: 10 }), length("strap_width", "Strap width", { min: 10 })],
    values: { pipe_od: od * IN, strap_width: 32, rod_diameter: (nominal > 4 ? 0.75 : nominal > 2 ? 0.625 : 0.375) * IN, rod_base: (od * IN) / 2 + 45 },
    geometry: [
      { kind: "box", center: [0, 0, f("-pipe_od / 2 - 2")], size: [{ param: "strap_width" }, f("pipe_od + 8"), 4], material: steel },
      ...([-1, 1] as const).map((side): GeometryPrimitive => ({ kind: "box", center: [0, f(`${side} * (pipe_od / 2 + 2)`), 18], size: [{ param: "strap_width" }, 4, f("pipe_od + 44")], material: steel })),
      { kind: "box", center: [0, 0, f("pipe_od / 2 + 38")], size: [{ param: "strap_width" }, f("pipe_od + 8"), 5], material: steel },
      rod(0), nut(0, f("rod_base + 5")),
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [{ param: "strap_width" }, f("pipe_od + 8")] }, { kind: "circle", center: [0, 0], radius: f("rod_diameter / 2") }],
  }));
  const strut = (width: number, slug: string, familyName: string, typeName: string, rods: readonly Dim[], description: string): LibraryEntry => hanger(slug, version, {
    familyName, typeName, description,
    params: [length("width", "Strut length", { min: 100 }), length("strut_size", "Strut size", { min: 20 })],
    values: { width: width * IN, strut_size: 41.3, rod_diameter: 0.5 * IN, rod_base: -60 },
    geometry: [
      { kind: "box", center: [0, 0, f("-strut_size / 2")], size: [{ param: "width" }, { param: "strut_size" }, { param: "strut_size" }], material: steel },
      ...rods.flatMap((x) => [rod(x), nut(x, f("-strut_size - 5")), nut(x, 5)]),
    ],
    symbol: [
      { kind: "rect", center: [0, 0], size: [{ param: "width" }, { param: "strut_size" }] },
      ...rods.map((x) => ({ kind: "circle" as const, center: [x, 0] as [Dim, Dim], radius: f("rod_diameter / 2") })),
    ],
  });
  return [
    ...clevis,
    ...TRAPEZE.map((w) => strut(w, `trapeze-${w}`, "Trapeze hanger, strut and rods", `${w}" wide`, [f("-width / 2 + 40"), f("width / 2 - 40")],
      "Generic strut trapeze with two threaded rods. Stands on the line its pipes or conduits bear on. Capacity and anchors aren't checked.")),
    strut(8, "strut-single", "Strut hanger, one rod", '8" strut', [f("-width / 2 + 25")],
      "Generic short strut on one threaded rod beside a single pipe or conduit. Stands on the line it bears on. Capacity and the anchor aren't checked."),
  ];
}
