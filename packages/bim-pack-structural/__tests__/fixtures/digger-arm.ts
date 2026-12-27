import { exampleFoldingLeaves, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { ArmSpec } from "../../src";

/** A made-up digger's arm. No maker's machine. Points are [y, z], mm, with every joint at 0. */
export const DIGGER_ARM = {
  house: "house", yieldMpa: 355, yieldSource: "Declared for this made-up machine", fullColorMpa: 90,
  links: [
    {
      name: "Boom", bodies: ["boom", "boom_upper", "boom_fittings"], pin: [500, 1700],
      path: [[500, 1700], [3500, 2950], [6500, 1700]],
      ram: { name: "Lift rams", base: [1000, 1150], eye: [3125, 2330], count: 2, boreMm: 120, rodMm: 85 },
      box: { widthMm: 450, depthMm: 650, webMm: 10, flangeMm: 14, fromMm: 0, toMm: 5785 },
    },
    {
      name: "Stick", bodies: ["stick", "stick_fittings"], pin: [6500, 1700],
      path: [[5900, 1700], [9500, 1700]],
      ram: { name: "Stick ram", base: [3200, 3600], eye: [5500, 2100], count: 1, boreMm: 140, rodMm: 95 },
      box: { widthMm: 350, depthMm: 500, webMm: 10, flangeMm: 12 },
    },
    {
      name: "Bucket", bodies: ["bucket"], pin: [9500, 1700], massKg: 900, centre: [10_000, 1700],
      ram: { name: "Bucket ram", base: [7200, 2180], eye: [9150, 2100], count: 1, boreMm: 120, rodMm: 85 },
    },
  ],
  load: { body: "weight", at: [10_050, 2300], massKg: 4003.5 },
} satisfies ArmSpec;

/** The digger's bodies and joints with nothing drawn on them, so its poses come from the same joints a drawn one has. */
export function diggerSkeleton(arm: ArmSpec = DIGGER_ARM): PartTypeDefinition {
  const still = exampleFoldingLeaves();
  if (!still.model || !("schema" in still.model) || still.model.schema !== 3) throw new Error("the example has bodies");
  const turn = (id: string, parent: string, y: number, z: number, param = id) => ({ kind: "revolute" as const, id, name: id, parent, child: id === "slew" ? "house" : id, axis: { at: { x: 150, y, z }, along: "x" as const }, value: { param } });
  const fixed = (parent: string, child: string) => ({ kind: "fixed" as const, id: child, name: child, parent, child });
  const angle = (name: string) => ({ name, label: name, kind: "angle" as const, min: -360, max: 360, default: 0 });
  return {
    ...still,
    typeParams: [], typeValues: {}, positions: [],
    instanceParams: [...["slew", "boom", "stick", "bucket"].map(angle), { name: "plumb", label: "Weight hangs plumb", kind: "angle", formula: "-(boom + stick + bucket)" }],
    behaviors: [{ kind: "struct.arm", ...arm }],
    model: {
      ...still.model,
      referencePlanes: [], sketches: [], profiles: [], features: [], types: [], closures: [],
      bodies: ["house", "boom", "boom_upper", "boom_fittings", "stick", "stick_fittings", "bucket", "weight"].map((id) => ({ id, name: id, features: [] })),
      joints: [
        { ...turn("slew", "ground", 0, 0), axis: { at: { x: 0, y: 0, z: 0 }, along: "z" } },
        turn("boom", "house", 500, 1700), fixed("boom", "boom_upper"), fixed("boom", "boom_fittings"),
        turn("stick", "boom", 6500, 1700), fixed("stick", "stick_fittings"),
        turn("bucket", "stick", 9500, 1700),
        turn("weight", "bucket", 10_050, 2300, "plumb"),
      ],
    },
  };
}
