/** A made-up rack: a red, a blue and a black panel, and a glass screen in front of the red one. The part brings its own materials. */
import { asElementId, type PartTypeDefinition } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

export const RACK_COLORS = { red: 0xc03020, blue: 0x2050c0, black: 0x101010, screen: 0x7ba9c4 } as const;
const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, "0")}`;
const PANELS = ["red", "blue", "black"] as const;

export const rack: PartTypeDefinition = {
  familyName: "Rack", typeName: "Made up", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  materials: [
    ...PANELS.map((word) => ({ id: `part.${word}`, name: word, color: hex(RACK_COLORS[word]) })),
    { id: "part.screen", name: "Screen", color: hex(RACK_COLORS.screen), opacity: 0.4 },
  ],
  geometry: [
    ...PANELS.map((word, i): PartTypeDefinition["geometry"][number] => ({ kind: "box", center: [-1200 + 1200 * i, 0, 1000], size: [1000, 100, 2000], material: `part.${word}` })),
    { kind: "box", center: [-1200, -500, 700], size: [1000, 20, 1000], material: "part.screen" },
  ],
  symbol: [{ kind: "rect", center: [0, 0], size: [3400, 1000] }], tagFields: ["mark"], source: { kind: "script" },
};

/** The rack on Level 1, in a 3D view "v" looking square at its front, shaded with edges. */
export function rackModel(partType = rack): Log {
  const m = twoLevels("surface-colors");
  m.ok({ type: "place_part", partId: "rack", typeId: "t.rack", partType, levelId: "L1", position: { x: 0, y: 0 } });
  m.ok({
    type: "create_3d_view", viewId: "v", name: "Rack",
    camera: { eye: { x: 0, y: -9000, z: 1000 }, target: { x: 0, y: 0, z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 4000 },
    cropBox: { center: { x: 0, y: 0, z: 1000 }, halfSize: { x: 2000, y: 1000, z: 1200 }, rotationDeg: 0 },
  });
  m.ok({ type: "set_view_properties", viewId: "v", props: { visualStyle: "shaded_edges" } });
  return m;
}
export const RACK = asElementId("rack");
