/**
 * @jest-environment node
 *
 * A pool leaves as separate IFC elements, each with a body: water, finishes as coverings, steps, a coping and a deck.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { commandSchema, withUpgradePolicy } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { danglingReferences, entityCounts, exportIfc, readStep } from "../src";

installFirstPartyAddOns();

it("writes each part of a pool as its own element", () => {
  const m = twoLevels("ifc-civil-pool");
  withUpgradePolicy(() => true, () => {
    m.ok(commandSchema.parse({
      type: "civil.layout_pool", poolId: "pool", name: "Garden pool", levelId: "L1", copingTopMm: 0, waterBelowMm: 150,
      outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0, radiusMm: 1500 }, { x: 10_000, y: 5000 }, { x: 0, y: 5000 }],
      depthLine: { from: { x: 0, y: 0 }, to: { x: 1000, y: 0 } }, depths: [{ alongMm: 0, depthMm: 1000 }, { alongMm: 10_000, depthMm: 2000 }],
      features: [{ kind: "steps", name: "Entry steps", side: 3, fromMm: 1500, lengthMm: 2000, treads: [{ runMm: 300, depthMm: 250 }, { runMm: 300, depthMm: 500 }] }],
      finishMm: 20, coping: { widthMm: 300, thicknessMm: 50, overhangMm: 0 }, deck: { widthMm: 1000, thicknessMm: 100 },
    }));
  });
  const { text } = exportIfc({ model: m.head, project: { id: "4a7c9e21-8b3d-4f6a-9c12-7e5f8a2b4c6e", name: "Pool" }, timeStamp: "2026-12-28T00:00:00Z" });
  const file = readStep(text);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({ IFCCOVERING: 3, IFCPAVEMENT: 1, IFCGEOGRAPHICELEMENT: 1, IFCBUILDINGELEMENTPROXY: 1 });
  expect(text).toMatch(/=IFCCOVERING\([^;]*'Floor finish'[^;]*\.FLOORING\.\);/);
  expect(text).toMatch(/=IFCCOVERING\([^;]*'Wall finish'[^;]*\.CLADDING\.\);/);
  expect(text).toMatch(/=IFCCOVERING\([^;]*'Coping'[^;]*\.COPING\.\);/);
  expect(text).toMatch(/=IFCGEOGRAPHICELEMENT\([^;]*'Garden pool'[^;]*'POOL_WATER'/);
  // Every element has a placed shape.
  const elements = [...text.matchAll(/=IFC(?:COVERING|PAVEMENT|GEOGRAPHICELEMENT|BUILDINGELEMENTPROXY)\(([^;]*)\);/g)];
  expect(elements.map((e) => /#\d+,#\d+/.test(e[1] ?? ""))).toEqual(elements.map(() => true));
});
