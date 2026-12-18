/**
 * @jest-environment node
 *
 * G15: clash reads a modeled part's real solid (the mesh the screen and the
 * sheets draw, as convex pieces), not its feature boxes. A duct inside the
 * hollow of a rooftop unit's curb is clear; one through its casing clashes.
 * Fails on round 14: shapes.ts tested the curb's feature box, which is solid
 * all the way across, so the duct in the hollow was a hard clash.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { exampleFoldingLeaves, exampleRooftopUnit, setPartMeshProvider, withUpgradePolicy } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { LintEngine } from "../src";
import { clearanceRules } from "../src/rules/packs/spatial";
import { config, FT, IN, Model, rulesFired, SUPPLY } from "./fixtures";

let mesh: MeshCache;
beforeAll(async () => {
  mesh = new MeshCache(await nodeManifoldEngine());
  setPartMeshProvider(mesh);
});
afterAll(() => setPartMeshProvider(null));

function withUnit(): Model {
  const m = new Model();
  m.ok({ type: "place_part", partId: "rtu-1", typeId: "g15-rtu", partType: exampleRooftopUnit(), levelId: "lvl-roof", position: { x: 20 * FT, y: 20 * FT }, mark: "RTU-1" });
  return m;
}

const small = { shape: "rect", width: 6 * IN, height: 4 * IN } as const;

describe("g15-clash-reads-mesh", () => {
  it("a duct inside the curb's hollow, under the unit, is clear", () => {
    const m = withUnit();
    // The curb is 14 in tall with 2 in walls around a 1.8 m x 1.0 m opening; the duct runs 0.6 m along its middle, 6 in up.
    m.duct("sa", SUPPLY, [[20 - 300 / FT, 20], [20 + 300 / FT, 20]], (6 * IN) / FT, small, "lvl-roof");
    const fired = rulesFired(m.head, []);
    expect(fired.get("clash-hard") ?? []).toEqual([]);
  });

  it("the same duct through the casing above still clashes", () => {
    const m = withUnit();
    m.duct("sa", SUPPLY, [[20 - 300 / FT, 20], [20 + 300 / FT, 20]], ((14 + 20) * IN) / FT, small, "lvl-roof");
    const engine = new LintEngine();
    const hard = () => {
      engine.build(m.head);
      return engine.check({ config: config() }).find(f => f.rule === "clash-hard");
    };
    expect(hard()?.message).toContain("mesh hulls");
    setPartMeshProvider(null);
    try {
      expect(hard()?.message).toContain("feature boxes");
    } finally {
      setPartMeshProvider(mesh);
    }
  });
});

it("keeps a possible travel contact when the modeled obstacle's solid cannot be read", () => {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "door", typeId: "folding-door", partType: exampleFoldingLeaves(),
    levelId: "lvl-1", position: { x: 10_000, y: 10_000 }, mark: "FD-1",
  }));
  m.ok({
    type: "place_part", partId: "rtu", typeId: "g15-rtu", partType: exampleRooftopUnit(),
    levelId: "lvl-1", position: { x: 10_350, y: 10_550 }, mark: "RTU-1",
  });
  const engine = new LintEngine(clearanceRules);
  engine.build(m.head);
  const read = jest.spyOn(mesh, "pieces").mockImplementationOnce(() => {
    throw new Error("The obstacle mesh is unavailable");
  });
  try {
    const hits = engine.check({ config: config() }).filter((f) => f.subject === "door/travel.swept");
    expect(read).toHaveBeenCalledTimes(1);
    expect(hits).toEqual([expect.objectContaining({
      severity: "warning",
      elementIds: ["door", "rtu"],
      message: expect.stringMatching(/possible contact.*RTU-1/i),
    })]);
  } finally {
    read.mockRestore();
  }
});
