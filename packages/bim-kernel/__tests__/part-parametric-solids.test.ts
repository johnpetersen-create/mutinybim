/**
 * @jest-environment node
 *
 * #2823: Pure kernel-level parametric geometry refusal (zero/negative sketch
 * dimensions and nonpositive primitives refused before saving, preserving last
 * valid state) and trade-neutral `resolvedPartSolids` derivation directly from
 * resolved rectangular join solids.
 */
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  partDefinition,
  partTypeIssues,
  resolvedPartSolids,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
} from "../src";

function emptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runCmd(model: ModelState, cmd: Command) {
  return withUpgradePolicy(() => true, () => executeCommand(model, cmd));
}

function commit(model: ModelState, cmd: Command): ModelState {
  const res = runCmd(model, cmd);
  if (!res.ok) throw new Error(`Expected commit to succeed for ${cmd.type}, got: ${res.error.code}: ${res.error.message}`);
  return res.model;
}

/** Pure synthetic 2-panel parametric frame built directly with PartModel2 (zero trade assumptions). */
function parametricTwoPanelType(): PartTypeDefinition {
  return partDefinition("Parametric frame", {
    typeName: "Two-panel test",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [
      { name: "overall_w", label: "Overall width", kind: "length", unit: "mm", min: 1, default: 1200 },
      { name: "stock_t", label: "Stock thickness", kind: "length", unit: "mm", min: 1, default: 18 },
      { name: "depth", label: "Depth", kind: "length", unit: "mm", min: 1, default: 344 },
      { name: "height", label: "Height", kind: "length", unit: "mm", min: 1, default: 900 },
    ],
    connectors: [],
    geometry: [],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "script" },
    model: {
      schema: 2,
      id: "param_frame_test",
      referencePlanes: [],
      sketches: [
        {
          id: "sk_side",
          name: "Side panel",
          plane: "base",
          points: [
            { id: "s1", u: -172, v: -600 },
            { id: "s2", u: 172, v: -600 },
            { id: "s3", u: 172, v: -582 },
            { id: "s4", u: -172, v: -582 },
          ],
          entities: [
            { kind: "line", id: "se1", a: "s1", b: "s2" },
            { kind: "line", id: "se2", a: "s2", b: "s3" },
            { kind: "line", id: "se3", a: "s3", b: "s4" },
            { kind: "line", id: "se4", a: "s4", b: "s1" },
          ],
          constraints: [
            { kind: "fix", point: "s1", u: { formula: "-depth / 2" }, v: { formula: "-overall_w / 2" } },
            { kind: "fix", point: "s2", u: { formula: "depth / 2" }, v: { formula: "-overall_w / 2" } },
            { kind: "fix", point: "s3", u: { formula: "depth / 2" }, v: { formula: "-overall_w / 2 + stock_t" } },
            { kind: "fix", point: "s4", u: { formula: "-depth / 2" }, v: { formula: "-overall_w / 2 + stock_t" } },
          ],
        },
        {
          id: "sk_bay",
          name: "Bay shelf",
          plane: "base",
          points: [
            { id: "b1", u: -167, v: -582 },
            { id: "b2", u: 167, v: -582 },
            { id: "b3", u: 167, v: -9 },
            { id: "b4", u: -167, v: -9 },
          ],
          entities: [
            { kind: "line", id: "be1", a: "b1", b: "b2" },
            { kind: "line", id: "be2", a: "b2", b: "b3" },
            { kind: "line", id: "be3", a: "b3", b: "b4" },
            { kind: "line", id: "be4", a: "b4", b: "b1" },
          ],
          constraints: [
            { kind: "fix", point: "b1", u: { formula: "-depth / 2 + 5" }, v: { formula: "-overall_w / 2 + stock_t" } },
            { kind: "fix", point: "b2", u: { formula: "depth / 2 - 5" }, v: { formula: "-overall_w / 2 + stock_t" } },
            { kind: "fix", point: "b3", u: { formula: "depth / 2 - 5" }, v: { formula: "-stock_t / 2" } },
            { kind: "fix", point: "b4", u: { formula: "-depth / 2 + 5" }, v: { formula: "-stock_t / 2" } },
          ],
        },
      ],
      profiles: [
        { id: "pr_side", name: "Side profile", sketch: "sk_side", outer: { edges: ["se1", "se2", "se3", "se4"] } },
        { id: "pr_bay", name: "Bay profile", sketch: "sk_bay", outer: { edges: ["be1", "be2", "be3", "be4"] } },
      ],
      features: [
        { kind: "extrude", id: "P1", name: "Side panel", operation: "join", profile: "pr_side", start: 0, end: { param: "height" } },
        { kind: "extrude", id: "P2", name: "Bay panel", operation: "join", profile: "pr_bay", start: { param: "stock_t" }, end: { formula: "2 * stock_t" } },
      ],
      symbols: [],
      planDisplay: "model",
      types: [],
    },
  });
}

describe("kernel parametric geometry refusal and resolvedPartSolids", () => {
  it("refuses zero (54 mm), negative (53 mm) and double-negative parametric sketch edits before saving, preserving last valid state", () => {
    let m = emptyModel("kernel-param-guard");
    m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "save_part_types",
      label: "Save parametric frame",
      types: [{ typeId: "test:param-frame", definition: parametricTwoPanelType() }],
    });
    m = commit(m, { type: "place_part", partId: "u1", typeId: "test:param-frame", levelId: "L1", position: { x: 0, y: 0 }, mark: "U-1" });
    m = commit(m, { type: "set_parameters", id: "u1", scope: "instance", values: { overall_w: 1500 } });

    // 54 mm -> bay span (54 - 3*18)/2 = 0 mm -> zero area refused.
    const r54 = runCmd(m, { type: "set_parameters", id: "u1", scope: "instance", values: { overall_w: 54 } });
    expect(r54.ok).toBe(false);
    if (!r54.ok) expect(r54.error.code).toBe("invalid_value");

    // 53 mm -> bay span -0.5 mm -> inverted loop refused (not clamped or flipped).
    const r53 = runCmd(m, { type: "set_parameters", id: "u1", scope: "instance", values: { overall_w: 53 } });
    expect(r53.ok).toBe(false);
    if (!r53.ok) expect(r53.error.code).toBe("invalid_value");

    // Simultaneous double-axis negative (overall_w 53 mm and depth 5 mm -> bay depth -5 mm, bay span -0.5 mm).
    const rDouble = runCmd(m, { type: "set_parameters", id: "u1", scope: "instance", values: { overall_w: 53, depth: 5 } });
    expect(rDouble.ok).toBe(false);

    // Placement with invalid values is also refused.
    const rPlace = runCmd(m, {
      type: "place_part",
      partId: "u-bad",
      typeId: "test:param-frame",
      levelId: "L1",
      position: { x: 2000, y: 0 },
      values: { overall_w: 53 },
    });
    expect(rPlace.ok).toBe(false);

    // Last valid state (1500 mm) is untouched.
    expect((m.elements["u1"] as PartInstance).values.overall_w).toBe(1500);
    const type = m.elements["test:param-frame"] as PartTypeElement;
    const solids = resolvedPartSolids(type.definition, (m.elements["u1"] as PartInstance).values);
    expect(solids.overlaps).toHaveLength(0);
    expect(solids.solids.map((s) => [s.id, s.dimensionsMm])).toEqual([
      ["P1", [900, 344, 18]],
      ["P2", [723, 334, 18]],
    ]);
  });

  it("works trade-neutrally for structural steel plates and marks unsupported/cut geometry unassessed", () => {
    const plateAssembly: PartTypeDefinition = partDefinition("Base plate assembly", {
      typeName: "BP-1",
      category: "generic",
      typeParams: [],
      typeValues: {},
      instanceParams: [{ name: "plate_w", label: "Plate width", kind: "length", unit: "mm", min: 1, default: 400 }],
      connectors: [],
      geometry: [
        { kind: "box", center: [0, 0, 12.5], size: [{ param: "plate_w" }, { param: "plate_w" }, 25] },
        { kind: "box", center: [0, -100, 87.5], size: [200, 12, 125] },
        { kind: "box", center: [0, 100, 87.5], size: [200, 12, 125] },
      ],
      symbol: [{ kind: "rect", center: [0, 0], size: [{ param: "plate_w" }, { param: "plate_w" }] }],
      tagFields: ["mark"],
      source: { kind: "script" },
    });
    expect(partTypeIssues(plateAssembly)).toEqual([]);
    const steel = resolvedPartSolids(plateAssembly, { plate_w: 500 });
    expect(steel.overlaps).toHaveLength(0);
    expect(steel.unassessed).toHaveLength(0);
    expect(steel.solids.map((s) => s.dimensionsMm)).toEqual([
      [500, 500, 25],
      [200, 125, 12],
      [200, 125, 12],
    ]);
    expect(steel.byThickness).toEqual([
      { thicknessMm: 25, count: 1, areaM2: 0.25, volumeM3: 0.00625 },
      { thicknessMm: 12, count: 2, areaM2: 0.05, volumeM3: 0.0006 },
    ]);

    // Unsupported geometry (cylinder) stays unassessed — never approximated by conservative bounds.
    const tank: PartTypeDefinition = partDefinition("Round tank", {
      typeName: "T-1",
      category: "generic",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "cylinder", center: [0, 0, 500], radius: 300, height: 1000, axis: "z" }],
      symbol: [{ kind: "circle", center: [0, 0], radius: 300 }],
      tagFields: ["mark"],
      source: { kind: "script" },
    });
    const tankSolids = resolvedPartSolids(tank, {});
    expect(tankSolids.solids).toHaveLength(0);
    expect(tankSolids.unassessed).toHaveLength(1);
    expect(tankSolids.unassessed[0]?.assessed).toBe(false);
    const mixed = resolvedPartSolids({ ...plateAssembly, geometry: [...plateAssembly.geometry, ...tank.geometry] });
    expect(mixed.solids).toHaveLength(3);
    expect(mixed.unassessed).toHaveLength(1);
    expect(mixed.envelopeMm).toBeNull();
  });
});
