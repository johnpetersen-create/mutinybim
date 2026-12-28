// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "../src";

const RULE = "wall-thickness-differs-from-type";
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } as const;

function findings(m: ReturnType<typeof twoLevels>): Finding[] {
  const engine = new LintEngine();
  engine.build(m.head);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === RULE);
}

function model() {
  const m = twoLevels("wall-type-thickness");
  m.head = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
  m.ok({ type: "create_element_type", typeId: "zz.type.ext", name: "Exterior R1", forKinds: ["wall"], size: { thicknessMm: 432 } });
  return m;
}

describe("a wall's thickness checked against its type (idea 283)", () => {
  it("reports a typed wall drawn thinner than its type, naming the wall, the type and the difference", () => {
    const m = model();
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: "zz.type.ext", size: { thicknessMm: 367 } });
    const hits = findings(m);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.elementIds).toEqual(["w", "zz.type.ext"]);
    expect(hits[0]?.severity).toBe("warning");
    expect(hits[0]?.message).toMatch(/367 mm thick, but its type Exterior R1 is 432 mm \(65 mm thinner\)/);
  });

  it("is quiet when the wall takes its type's thickness, and for walls with no type or a type without a thickness", () => {
    const m = model();
    m.ok({ type: "create_element", elementId: "typed", kind: "wall", levelId: "L1", placement: LINE, typeId: "zz.type.ext" });
    m.ok({ type: "create_element", elementId: "untyped", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 } }, size: { thicknessMm: 150 } });
    m.ok({ type: "create_element_type", typeId: "zz.type.plain", name: "Plain", forKinds: ["wall"] });
    m.ok({ type: "create_element", elementId: "plain", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 6000 }, end: { x: 6000, y: 6000 } }, typeId: "zz.type.plain", size: { thicknessMm: 180 } });
    expect(findings(m)).toEqual([]);
  });

  it("locates a thicker wall at its raised base and honors the tolerance boundary", () => {
    const m = model();
    m.ok({ type: "create_element", elementId: "raised", kind: "wall", levelId: "L2", placement: LINE,
      typeId: "zz.type.ext", baseOffsetMm: 200, size: { thicknessMm: 457.4 } });
    const hits = findings(m);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain("25.4 mm thicker");
    expect(hits[0]?.at.z_ft).toBeCloseTo(4200 / 304.8, 4);
    const engine = new LintEngine();
    engine.build(m.head);
    expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, tolerance_in: 1 }, onlyRules: [RULE] })).toEqual([]);
  });

  it("clears once the wall is set to its type's thickness", () => {
    const m = model();
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: "zz.type.ext", size: { thicknessMm: 367 } });
    expect(findings(m)).toHaveLength(1);
    m.ok({ type: "set_element_type", elementIds: ["w"], typeId: null });
    m.ok({ type: "set_element_type", elementIds: ["w"], typeId: "zz.type.ext" });
    expect(findings(m)).toEqual([]);
  });
});
