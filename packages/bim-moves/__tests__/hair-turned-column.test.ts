/** @jest-environment node */
// A long column turned by a hair still reaches past its square outline, and 3D draws it turned. Distances worked by hand.
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkStraightMove } from "../src";

const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;

it("a column turned 0.00005 degrees is in the way where the turn puts it", () => {
  // 200 x 8000 on plan. The turn moves its far end 4000 x sin(0.00005 degrees) = 0.0035 mm toward the crate, which slides by 0.002 mm off its square face.
  const slide = (rotationDeg: number) => {
    const list = [rec("floor", "level", { name: "floor", elevationMm: 0 }),
      rec("column", "column", { material: "concrete", position: { x: 0, y: 0 }, size: { x: 200, y: 8000 }, height: 3000, placement: { kind: "point", levelId: "floor", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg } }),
      rec("crate-type", "part_type", { definition: { familyName: "T", typeName: "Crate", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 500], size: [100, 100, 1000] }],
        symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
      rec("crate", "part", { typeId: "crate-type", levelId: "floor", position: { x: -150.002, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {}, mark: "crate" })];
    const model: ModelState = { modelId: "m", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS, elements: Object.fromEntries(list.map(e => [e.id, e])) };
    return checkStraightMove(model, { partId: "crate", kind: "slide", localAxis: [0, 1, 0], fromMm: 0, toMm: 3940 }, []);
  };
  expect(slide(0).state).toBe("clear");
  // The face has come 0.002 mm nearer 0.002 / sin(0.00005 degrees) = 2291.8 mm up the column. The crate's front starts at 50.
  const met = slide(0.00005);
  expect(met).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "column" }] });
  expect(met.firstContactMm).toBeCloseTo(2241.8, 1);
  // Turned the other way, the same end leans off.
  expect(slide(-0.00005).state).toBe("clear");
});
