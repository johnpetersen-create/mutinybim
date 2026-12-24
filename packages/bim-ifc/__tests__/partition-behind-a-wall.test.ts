// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A wall with a room on both sides is INTERNAL in every room's
 * `IfcRelSpaceBoundary`, also where a partition meets its far side at the
 * middle. Before, it was written EXTERNAL for the room opposite the partition.
 */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exported, ofType, ref, text } from "./a13a-ifc-support";

it("writes the wall INTERNAL for the room opposite the partition, and the outside walls EXTERNAL", () => {
  const m = twoLevels();
  const wall = (id: string, x0: number, y0: number, x1: number, y1: number) =>
    m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", placement: { kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  wall("s", 0, 0, 12000, 0); wall("se", 12000, 0, 12000, 4000); wall("shared", 12000, 4000, 0, 4000); wall("sw", 0, 4000, 0, 0);
  wall("ne", 12000, 4000, 12000, 8000); wall("n", 12000, 8000, 0, 8000); wall("nw", 0, 8000, 0, 4000); wall("part", 6000, 4000, 6000, 8000);
  for (const [id, sx, sy] of [["long", 6000, 2000], ["west", 1000, 6000], ["east", 11000, 6000]] as const) m.ok({ type: "place_space_in_walls", spaceId: id, levelId: "L1", seed: { x: sx, y: sy }, number: id, name: "Office" });
  const file = exported(m.head).file;
  const byWall = new Map<number, string[]>();
  for (const b of ofType(file, "IFCRELSPACEBOUNDARY")) {
    const id = ref(b, 5);
    if (id !== undefined && id !== null) byWall.set(id, [...(byWall.get(id) ?? []), text(b, 8) ?? ""]);
  }
  // Two walls stand between rooms: the shared one (three rooms) and the partition (two). The other six face outdoors, the north one from two rooms.
  const sides = [...byWall.values()].map((v) => v.sort().join(" ")).sort();
  expect(sides).toEqual(["EXTERNAL", "EXTERNAL", "EXTERNAL", "EXTERNAL", "EXTERNAL", "EXTERNAL EXTERNAL", "INTERNAL INTERNAL", "INTERNAL INTERNAL INTERNAL"]);
});
