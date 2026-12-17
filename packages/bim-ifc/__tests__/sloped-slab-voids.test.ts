/** @jest-environment node */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exported, ofType, refs } from "./a13a-ifc-support";

it("sweeps the ramp opening in the same inclined frame as the perimeter", () => {
  const m = twoLevels("sloping-opening");
  const rect = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  m.ok({ type: "create_element", elementId: "floor", levelId: "L2", kind: "slab", placement: { kind: "area", outline: rect(500, 200, 10000, 4000), holes: [rect(1500, 1200, 2000, 1000)], slope: { directionDeg: 0, rise: 0.25 } }, size: { thicknessMm: 200 }, baseOffsetMm: 300 });
  const { file } = exported(m.head);
  const profiles = ofType(file, "IFCARBITRARYPROFILEDEFWITHVOIDS");
  expect(profiles).toHaveLength(1);
  const inner = file.entities.get(refs(profiles[0]!, 3)[0]!)!;
  const points = refs(inner, 0).map((id) => file.entities.get(id)!.args[0]);
  expect(points).toHaveLength(5);
  const xs = points.map((xy) => {
    const x = xy?.kind === "list" && xy.items[0];
    return x && x.kind === "number" ? x.value : NaN;
  });
  expect(Math.min(...xs)).toBeCloseTo(1000 * Math.hypot(1, 0.25), 3);
  expect(Math.max(...xs)).toBeCloseTo(3000 * Math.hypot(1, 0.25), 3);
});
