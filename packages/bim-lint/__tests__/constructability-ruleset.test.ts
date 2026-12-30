// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, importedBodiesChanged, carryRevision, ELEMENT_KIND_POINT, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  LintEngine, ALL_RULES, CONSTRUCTABILITY_CATEGORIES, LINT_RULE_POINT, constructabilityOptionsProblem, constructabilityReview, constructabilityRules,
  readLintConfig, rulesFor, RULESETS, type RuleDef,
} from "../src";

const IN = 25.4;
const FT = 304.8;
const STOREY = 10 * FT;
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** The built-in rules of the set and their categories. A change here changes what the set means: say why in review. */
const BUILT_IN = {
  "wall-top-structure-gap": "gap at structure",
  "wall-junction-coverage": "gap at structure",
  "wall-junction-clearance": "gap at structure",
  "wall-floor-junction-clearance": "gap at structure",
  "wall-top-slab-clearance": "gap at structure",
  "ceiling-through-roof": "through the shell",
  "slab-opening-invalid": "opening conflict",
  "clearance-intrusion": "no service clearance",
  "dedicated-space-intrusion": "no service clearance",
  "saved-operation-blocked": "no service clearance",
  "floating-equipment": "unsupported",
  "no-host": "unsupported",
  "open-run-end": "open end",
} as const;

/** A partition on Level 1 tied 10 in. under Level 2, under an 8 in. slab: it stops 2 in. short. */
function partitionUnderSlab(topOffsetIn = -10): ModelState {
  const m = twoLevels("constructability");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: STOREY });
  m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2", values: { mark: "S-2" }, placement: { kind: "area", outline: box(-2 * FT, -6 * FT, 22 * FT, 6 * FT) }, size: { thicknessMm: 8 * IN } });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, values: { mark: "P-1" }, size: { thicknessMm: 4.875 * IN }, topLevelId: "L2", topOffsetMm: topOffsetIn * IN });
  return m.head;
}

describe("the constructability rule set", () => {
  it("is a rule set people can name", () => {
    expect(RULESETS).toContain("constructability");
    expect(readLintConfig({ ruleset: "constructability" }).ruleset).toBe("constructability");
  });

  it("runs exactly the rules that name a category, and only those", () => {
    const ids = rulesFor(ALL_RULES, readLintConfig({ ruleset: "constructability" })).map((r) => r.id).sort();
    expect(ids).toEqual(Object.keys(BUILT_IN).sort());
    // With the first-party add-ons, the architecture door rules join under "blocked door".
    expect(Object.fromEntries(constructabilityRules().map((r) => [r.id, r.constructability]))).toEqual({ ...BUILT_IN, "architecture.door_clearance": "blocked door", "architecture.exterior_door_landing": "blocked door" });
    // Noisy or spec-driven checks stay out: an open part port, a penetration, a junction's target.
    for (const out of ["open-part-connector", "wall-junction-target", "clash-hard"]) expect(ids).not.toContain(out);
  });

  it("keeps its categories and their order", () => {
    expect(CONSTRUCTABILITY_CATEGORIES).toEqual(["gap at structure", "through the shell", "opening conflict", "no service clearance", "blocked door", "unsupported", "open end"]);
  });

  it("takes in an add-on's rule that names a category, without knowing its id", () => {
    const rule: RuleDef = { id: "acme.hanger_spacing", title: "Hangers too far apart", severity: "warning", scope: "document", version: 1, constructability: "unsupported", check: () => [] } as unknown as RuleDef;
    const pack = definePack({ id: "acme", name: "Acme", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LINT_RULE_POINT, [rule])]);
    withPackSet(PackSet.create([pack]), () => {
      expect(constructabilityRules().map((r) => r.id)).toContain("acme.hanger_spacing");
    });
  });
});

describe("constructabilityReview", () => {
  it("counts a wall top gap once, under its category and level, with the elements it names", () => {
    const review = constructabilityReview(partitionUnderSlab());
    expect(review.total).toBe(1);
    expect(review.byCategory).toEqual({ ...Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])), "gap at structure": 1 });
    expect(review.findings).toMatchObject([{ rule: "wall-top-structure-gap", category: "gap at structure", elementIds: ["slab", "wall"], level: "Level 1" }]);
    expect(review.byLevel).toEqual([{ level: "Level 1", total: 1, byCategory: review.byCategory }]);
    expect(review.outside).toBeUndefined();
    // Rules with nothing to check say so rather than read as a pass.
    expect(review.rules.find((r) => r.rule === "clearance-intrusion")).toMatchObject({ state: "not run", why: expect.any(String) });
    expect(review.rules.find((r) => r.rule === "wall-top-structure-gap")).toMatchObject({ state: "ran", findings: 1 });
  });

  it("keeps an asked level with zero findings and counts the rest as outside", () => {
    const model = partitionUnderSlab();
    const upper = constructabilityReview(model, { levels: ["Level 2"] });
    expect(upper.total).toBe(0);
    expect(upper.outside).toBe(1);
    expect(constructabilityReview(model, { levels: ["Level 2"], categories: ["open end"] }).outside).toBe(0);
    expect(constructabilityReview(model, { levels: ["Level 2"], categories: ["gap at structure"] }).outside).toBe(1);
    expect(constructabilityReview(model, { levels: ["Level 2"], minSeverity: "error" }).outside).toBe(0);
    expect(upper.byLevel).toEqual([{ level: "Level 2", total: 0, byCategory: Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])) }]);
    // A level by its id, in any case, is the same level.
    expect(constructabilityReview(model, { levels: ["l1"] })).toMatchObject({ total: 1, outside: 0 });
  });

  it("refuses an empty list rather than reading it as 'all', and names the levels for an unknown one", () => {
    const model = partitionUnderSlab();
    expect(() => constructabilityReview(model, { levels: [] })).toThrow(/levels is empty/);
    expect(() => constructabilityReview(model, { categories: [] })).toThrow(/categories is empty/);
    expect(() => constructabilityReview(model, { levels: ["Level 9"] })).toThrow('No level is named "Level 9". Levels: Level 1, Level 2.');
    expect(() => constructabilityReview(model, { categories: ["missing framing" as never] })).toThrow(/"missing framing" is not a category/);
    expect(constructabilityOptionsProblem(model, { maxFindings: 1001 })).toMatch(/0 to 1000/);
    expect(constructabilityOptionsProblem(model, { maxFindings: 1.5 })).toMatch(/whole number/);
    expect(constructabilityOptionsProblem(model, { minSeverity: "constructor" as never })).toMatch(/minSeverity/);
    expect(constructabilityOptionsProblem(model, { minSeverity: "fatal" as never })).toMatch(/minSeverity/);
  });

  it("lists up to maxFindings while the counts cover every finding, at the exact boundary", () => {
    const model = partitionUnderSlab();
    expect(constructabilityReview(model, { maxFindings: 0 })).toMatchObject({ total: 1, shown: 0, findings: [] });
    expect(constructabilityReview(model, { maxFindings: 1 })).toMatchObject({ total: 1, shown: 1 });
    expect(constructabilityReview(model, { maxFindings: 1000 })).toMatchObject({ total: 1, shown: 1 });
  });

  it("narrows by category and severity, and an untouched category counts zero", () => {
    const model = partitionUnderSlab();
    expect(constructabilityReview(model, { categories: ["open end"] })).toMatchObject({ total: 0, findings: [] });
    expect(constructabilityReview(model, { categories: ["gap at structure"] }).total).toBe(1);
    expect(constructabilityReview(model, { minSeverity: "error" }).total).toBe(0);
  });

  it("advances on an edit and reindexes after an imported body changes", () => {
    const before = partitionUnderSlab();
    const after = { ...before, elements: { ...before.elements } };
    const build = jest.spyOn(LintEngine.prototype, "build");
    const advance = jest.spyOn(LintEngine.prototype, "advance");
    const first = constructabilityReview(before);
    expect(constructabilityReview(before)).toBe(first);
    carryRevision(before.elements, after.elements, ["wall"]);
    const revised = constructabilityReview(after);
    expect(revised).toEqual(first);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
    importedBodiesChanged();
    expect(constructabilityReview(after)).not.toBe(revised);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("follows the model: a fixed wall top leaves nothing to count", () => {
    expect(constructabilityReview(partitionUnderSlab()).total).toBe(1);
    expect(constructabilityReview(partitionUnderSlab(-8)).total).toBe(0);
  });

  it("reports a solid it could not read rather than dropping it", () => {
    const fault = (): never => { throw new Error("injected fault"); };
    const pack = definePack({ id: "cfail", name: "Unreadable", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [{ kind: "cfail.ring", label: "Ring", solid: fault }])]);
    withPackSet(PackSet.create([pack]), () => {
      const model = partitionUnderSlab();
      const ring = { id: asElementId("ring"), version: 1, authoredRev: {}, kind: "cfail.ring", levelId: asElementId("L1") } as unknown as BimElement;
      const review = constructabilityReview({ ...model, elements: { ...model.elements, ring } });
      expect(review.unread).toMatchObject({ count: 1, elementIds: ["ring"] });
      expect(review.unread?.message).toMatch(/could not be read/);
      // Off the asked levels it is not this review's to report.
      expect(constructabilityReview({ ...model, elements: { ...model.elements, ring } }, { levels: ["Level 2"] }).unread).toBeUndefined();
    });
  });
});
