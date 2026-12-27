/** @jest-environment node */
import { qty } from "@permitzip/bim-units";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_PACK, CIVIL_CLASS, CIVIL_PARAM, STORM_INLET_TYPE, WATER_TRAPPED, WATER_TRAPPED_RULE, gradingSurfaceRecord, readSurfacePonding } from "@permitzip/bim-pack-civil";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";
const yard = gradingSurfaceRecord(asElementId("yard"), {
  id: "yard", name: "yard", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm",
  points: [[0, 0, 300], [2000, 0, 300], [2000, 2000, 300], [0, 2000, 300], [1000, 1000, 0]].map(([x = 0, y = 0, z = 0], i) => ({ id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm") })),
  faces: [{ a: 0, b: 1, c: 4 }, { a: 1, b: 2, c: 4 }, { a: 2, b: 3, c: 4 }, { a: 3, b: 0, c: 4 }],
});

describe("civil water-trapped incremental scope", () => {
  it("full and incremental native rule agree after rim-only and basin-only edits", () => {
    const set = PackSet.create([CIVIL_PACK]);
    const id = "ponding-native-edit";
    bindModelPacks(id, set);
    let m: ModelState = { modelId: id, revision: asRevision(0), elements: { yard }, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    function edit(command: Parameters<typeof executeCommand>[1]) {
      const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
      if (!result.ok) throw Error(result.error.message);
      m = { ...result.model, revision: asRevision(m.revision + 1) };
    }
    edit({ type: "create_level", levelId: "site", name: "Site", elevationMm: 0 });
    edit({ type: "place_part", partId: "drain", typeId: "inlet-type", partType: STORM_INLET_TYPE, levelId: "site", position: { x: 1000, y: 1000 }, mark: "Drain" });
    edit({ type: "set_element_class", elementIds: ["drain"], classId: CIVIL_CLASS.stormInlet });
    edit({ type: "set_element_values", elementIds: ["drain"], values: { [CIVIL_PARAM.rimElevation]: 100 } });
    const engine = new LintEngine([WATER_TRAPPED]);
    engine.build(m);
    const full = () => runPackLint(m, set).filter(f => f.rule === WATER_TRAPPED_RULE);
    expect(full()).toHaveLength(1);
    const previous = m;
    edit({ type: "set_element_values", elementIds: ["drain"], values: { [CIVIL_PARAM.rimElevation]: 0 } });
    engine.advance(m, ["drain"]);
    expect(engine.run({ box: null, documents: [], changed: ["drain"] }, { config: DEFAULT_LINT_CONFIG, previous })).toEqual(full());
    expect(full()).toHaveLength(0);
    const beforeRise = m;
    edit({ type: "set_element_values", elementIds: ["drain"], values: { [CIVIL_PARAM.rimElevation]: 100 } });
    engine.advance(m, ["drain"]);
    expect(engine.run({ box: null, documents: [], changed: ["drain"] }, { config: DEFAULT_LINT_CONFIG, previous: beforeRise })).toEqual(full());
    expect(full()).toHaveLength(1);
    const beforeBasin = m;
    edit({ type: "create_element", elementId: "basin", kind: "slab", levelId: "site", size: { thicknessMm: 100 }, placement: { kind: "area", outline: [{ x: -100, y: -100 }, { x: 2100, y: -100 }, { x: 2100, y: 2100 }, { x: -100, y: 2100 }] } });
    edit({ type: "set_element_class", elementIds: ["basin"], classId: CIVIL_CLASS.basinBase });
    engine.advance(m, ["basin"]);
    expect(engine.run({ box: null, documents: [], changed: ["basin"] }, { config: DEFAULT_LINT_CONFIG, previous: beforeBasin })).toEqual(full());
    expect(full()).toHaveLength(0);
  });

  it("a planned inlet at the origin cannot drain terrain before placement or after unplacement", () => {
    // A planned part's (0,0) is a placeholder, so make it coincide with the low point.
    const bowl = gradingSurfaceRecord(asElementId("bowl"), {
      id: "bowl", name: "bowl", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm",
      points: [[-1000, -1000, 300], [1000, -1000, 300], [1000, 1000, 300], [-1000, 1000, 300], [0, 0, 0]].map(([x = 0, y = 0, z = 0], i) => ({ id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm") })),
      faces: [{ a: 0, b: 1, c: 4 }, { a: 1, b: 2, c: 4 }, { a: 2, b: 3, c: 4 }, { a: 3, b: 0, c: 4 }],
    });
    const set = PackSet.create([CIVIL_PACK]);
    const id = "ponding-native-lifecycle";
    bindModelPacks(id, set);
    let m: ModelState = { modelId: id, revision: asRevision(0), elements: { bowl }, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    function edit(command: Parameters<typeof executeCommand>[1]) {
      const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
      if (!result.ok) throw Error(result.error.message);
      m = { ...result.model, revision: asRevision(m.revision + 1) };
    }
    edit({ type: "create_level", levelId: "site", name: "Site", elevationMm: 0 });
    edit({ type: "plan_part", partId: "drain", typeId: "inlet-type", partType: STORM_INLET_TYPE, levelHint: "site", mark: "Drain" });
    edit({ type: "set_element_class", elementIds: ["drain"], classId: CIVIL_CLASS.stormInlet });
    const engine = new LintEngine([WATER_TRAPPED]);
    engine.build(m);
    const full = () => runPackLint(m, set).filter(f => f.rule === WATER_TRAPPED_RULE);
    const assertPonding = (wet: boolean) => {
      const result = readSurfacePonding(m.elements)[0]?.result;
      expect(result?.status).toBe("ok");
      if (wet) expect(result?.pockets[0]).toMatchObject({ depthMm: 300, classification: "ponding" });
      else expect(result?.pockets).toHaveLength(0);
      expect(full()).toHaveLength(wet ? 1 : 0);
    };
    const editAndCheck = (command: Parameters<typeof executeCommand>[1], wet: boolean) => {
      const previous = m;
      edit(command);
      engine.advance(m, ["drain"]);
      expect(engine.run({ box: null, documents: [], changed: ["drain"] }, { config: DEFAULT_LINT_CONFIG, previous })).toEqual(full());
      assertPonding(wet);
    };
    assertPonding(true);
    editAndCheck({ type: "set_element_values", elementIds: ["drain"], values: { [CIVIL_PARAM.rimElevation]: 0 } }, true);
    editAndCheck({ type: "place_planned_part", partId: "drain", levelId: "site", position: { x: 0, y: 0 } }, false);
    editAndCheck({ type: "unplace_part", partId: "drain" }, true);
    editAndCheck({ type: "place_planned_part", partId: "drain", levelId: "site", position: { x: 0, y: 0 } }, false);
    editAndCheck({ type: "delete_elements", ids: ["drain"], policy: "cascade" }, true);
  });
});
