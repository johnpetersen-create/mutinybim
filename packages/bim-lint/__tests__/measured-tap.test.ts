/** @jest-environment node */
import { withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { config, engineFor, Model, RETURN, SUPPLY } from "./fixtures";

const hard = { config: config(), onlyRules: ["clash-hard"] };
const tapId = "branch-f1";
const branchId = "branch-s1";

function crossingAt(y: number) {
  const m = new Model();
  const duct = { type: "route_run", domain: "duct", levelId: "lvl-1", elevationMm: 3150, system: SUPPLY } as const;
  withUpgradePolicy(() => true, () => {
    m.ok({ ...duct, idPrefix: "trunk", size: { shape: "rect", width: 600, height: 300 }, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
    m.ok({ ...duct, idPrefix: "branch", from: { kind: "run_branch", segmentId: "trunk-s1" },
      size: { shape: "round", diameter: 150 }, points: [{ x: 2000, y: 0 }, { x: 2000, y: 1500 }] });
    m.ok({ ...duct, idPrefix: "cross", system: RETURN, size: { shape: "round", diameter: 30 },
      points: [{ x: 1800, y }, { x: 2200, y }] });
  });
  // IFC gives the collar a measured length, with no library family. The branch axis starts at the trunk face.
  const tap = m.head.elements[tapId];
  if (tap?.kind !== "run_fitting" || tap.fittingType !== "tap") throw new Error("Expected a tap");
  return (tapDepthMm?: number): ModelState => ({
    ...m.head, elements: { ...m.head.elements, [tapId]: { ...tap, family: undefined, tapDepthMm } },
  });
}

it("attributes a crossing in a measured collar to the tap, including in a tap-only check", () => {
  // The trunk ends at y=300. The crossing spans 310–340, wholly inside the 50 mm collar.
  const model = crossingAt(325)(50);
  const engine = engineFor(model);
  const scope = engine.scopeFor([tapId], engine.boxesIn(model, [tapId]), [], 1000);
  const hit = [{ elementIds: expect.arrayContaining([tapId, "cross-s1"]) }];
  expect(engine.run({ ...scope, pairsFrom: [tapId] }, hard)).toMatchObject(hit);
  expect(engine.check(hard)).toMatchObject(hit);
  expect(engineFor(crossingAt(425)(50)).check(hard)).toMatchObject([
    { elementIds: expect.arrayContaining([branchId, "cross-s1"]) },
  ]);
});

it("refreshes the branch when a tap gains or loses a measured collar", () => {
  const fixture = crossingAt(325);
  const bare = fixture();
  const measured = fixture(50);
  const engine = engineFor(bare);
  const branchHit = [{ elementIds: expect.arrayContaining([branchId, "cross-s1"]) }];
  expect(engine.check(hard)).toMatchObject(branchHit);
  expect(engine.withTypedInstances([tapId], bare, measured)).toContain(branchId);
  engine.advance(measured, [tapId]);
  expect(engine.check(hard)).toMatchObject([{ elementIds: expect.arrayContaining([tapId, "cross-s1"]) }]);
  engine.advance(bare, [tapId]);
  expect(engine.check(hard)).toMatchObject(branchHit);
});
