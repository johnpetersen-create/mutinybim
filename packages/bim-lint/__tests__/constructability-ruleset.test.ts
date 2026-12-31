// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, importedBodiesChanged, carryRevision, ELEMENT_KIND_POINT, planCommit, withUpgradePolicy, type BimElement, type Command, type ModelState, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  LintEngine, ALL_RULES, CEILING_NO_STRUCTURE_ABOVE_RULE, CONSTRUCTABILITY_CATEGORIES, FLOOR_OPENING_NO_EDGE_FRAMING_RULE, LINT_RULE_POINT, UNSUPPORTED_RUN_RULE,
  constructabilityOptionsProblem, constructabilityReview, constructabilityRules, isNotChecked, planRuleSettings,
  readLintConfig, rulesFor, RULESETS, type RuleDef,
} from "../src";
import { linkedBuilding, Model as FixtureModel } from "./fixtures";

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
  "floor-opening-no-edge-framing": "opening conflict",
  "clearance-intrusion": "no service clearance",
  "dedicated-space-intrusion": "no service clearance",
  "saved-operation-blocked": "no service clearance",
  "floating-equipment": "unsupported",
  "no-host": "unsupported",
  "unsupported-run": "unsupported",
  "ceiling-no-structure-above": "unsupported",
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
    // With the first-party add-ons, the architecture door rules join under "blocked door" and fall hazard under "fall hazard".
    expect(Object.fromEntries(constructabilityRules().map((r) => [r.id, r.constructability]))).toEqual({
      ...BUILT_IN,
      "architecture.door_clearance": "blocked door",
      "architecture.exterior_door_landing": "blocked door",
      "architecture.fall_hazard": "fall hazard",
    });
    // Noisy or spec-driven checks stay out: an open part port, a penetration, a junction's target.
    for (const out of ["open-part-connector", "wall-junction-target", "clash-hard"]) expect(ids).not.toContain(out);
    // Constructability-only rules stay out of default, coordination, documents and issue rulesets.
    for (const ruleset of ["default", "coordination", "documents", "issue"] as const) {
      const otherIds = rulesFor(ALL_RULES, readLintConfig({ ruleset })).map((r) => r.id);
      expect(otherIds).not.toContain(UNSUPPORTED_RUN_RULE);
      expect(otherIds).not.toContain(CEILING_NO_STRUCTURE_ABOVE_RULE);
      expect(otherIds).not.toContain(FLOOR_OPENING_NO_EDGE_FRAMING_RULE);
    }
  });

  it("keeps its categories and their order", () => {
    expect(CONSTRUCTABILITY_CATEGORIES).toEqual(["gap at structure", "through the shell", "opening conflict", "no service clearance", "blocked door", "unsupported", "open end", "fall hazard"]);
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

function commitAll(head: ModelState, commands: readonly Command[]): ModelState {
  let state = head;
  let seq = 0;
  for (const command of commands) {
    seq += 1;
    const res = withUpgradePolicy(() => true, () => planCommit(state, [], {
      idempotencyKey: `cr-test-${seq}-${command.type}`,
      baseRevision: state.revision,
      actor: { id: "user:reviewer", name: "Reviewer", kind: "human" },
      command,
    }));
    if (!res.ok) throw new Error(`Expected ${command.type} to commit: ${res.error.message}`);
    state = res.model;
  }
  return state;
}

const HANGER_TYPE: PartTypeDefinition = {
  familyName: "Trapeze hanger",
  typeName: "Standard channel",
  category: "generic",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [50, 400, 40] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [50, 400] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

const SUSPENDED_LIGHT_TYPE: PartTypeDefinition = {
  familyName: "Suspended linear luminaire",
  typeName: "4 ft pendant",
  category: "lighting_fixture",
  hosting: "suspended",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [1200, 100, 80] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1200, 100] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

const CEILING_DIFFUSER_TYPE: PartTypeDefinition = {
  familyName: "Supply diffuser",
  typeName: "24x24 ceiling",
  category: "air_terminal",
  hosting: "ceiling",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 120] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

const UNKNOWN_LIGHT_TYPE: PartTypeDefinition = {
  familyName: "Custom light",
  typeName: "Unclassified",
  category: "lighting_fixture",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 100] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

describe("unsupported-run constructability rule", () => {
  function runModel(lengthFt: number, vertical = false): ModelState {
    const m = twoLevels("unsupported-run-test");
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 16 * FT });
    if (vertical) {
      m.ok({
        type: "route_run", idPrefix: "riser", levelId: "L1", domain: "duct",
        system: { id: "sa", kind: "supply_air", name: "Supply Air" },
        size: { shape: "rect", width: 12 * IN, height: 10 * IN },
        elevationMm: 2 * FT,
        points: [{ x: 0, y: 0, elevationMm: 2 * FT }, { x: 0, y: 0, elevationMm: (2 + lengthFt) * FT }],
      });
    } else {
      m.ok({
        type: "route_run", idPrefix: "trunk", levelId: "L1", domain: "duct",
        system: { id: "sa", kind: "supply_air", name: "Supply Air" },
        size: { shape: "rect", width: 14 * IN, height: 10 * IN },
        elevationMm: 9 * FT,
        points: [{ x: 0, y: 0 }, { x: lengthFt * FT, y: 0 }],
      });
    }
    return m.head;
  }

  it("flags a horizontal run longer than 10 ft with no declared support, and clears once supported", () => {
    const unsupported = runModel(18);
    const before = constructabilityReview(unsupported, { categories: ["unsupported"] });
    expect(before.findings).toMatchObject([{ rule: UNSUPPORTED_RUN_RULE, category: "unsupported", severity: "warning", elementIds: ["trunk-s1"], level: "Level 1" }]);
    expect(before.findings[0]?.message).toMatch(/18'-0".*no declared support/);

    // Placing a hanger and assigning supportedRunId resolves the finding.
    const supported = commitAll(unsupported, [
      { type: "place_part", partId: "hanger-1", typeId: "t-hanger", partType: HANGER_TYPE, levelId: "L1", position: { x: 9 * FT, y: 0 }, offsetMm: 9 * FT - 6 * IN, mark: "H-1" },
      { type: "set_run_support", partId: "hanger-1", segmentId: "trunk-s1" },
    ]);
    expect(constructabilityReview(supported, { categories: ["unsupported"] }).findings).toEqual([]);
  });

  it("skips short runs at or under the threshold, vertical risers, and reports not run when no horizontal runs exist", () => {
    expect(constructabilityReview(runModel(10), { categories: ["unsupported"] }).findings).toEqual([]);
    expect(constructabilityReview(runModel(8), { categories: ["unsupported"] }).findings).toEqual([]);
    expect(constructabilityReview(runModel(14, true), { categories: ["unsupported"] }).findings).toEqual([]);
    const archOnly = constructabilityReview(partitionUnderSlab());
    expect(archOnly.rules.find((r) => r.rule === UNSUPPORTED_RUN_RULE)).toMatchObject({ state: "not run", why: expect.stringMatching(/No horizontal/) });
  });

  it("respects per-run support_spacing_mm and ignores planned/unplaced support stubs", () => {
    const base = runModel(12);
    // A planned (unplaced) part with supportedRunId does not count as installed support.
    const withHanger = commitAll(base, [
      { type: "place_part", partId: "hanger-stub", typeId: "t-hanger", partType: HANGER_TYPE, levelId: "L1", position: { x: 6 * FT, y: 0 }, offsetMm: 9 * FT, mark: "H-STUB" },
      { type: "set_run_support", partId: "hanger-stub", segmentId: "trunk-s1" },
    ]);
    const stub = withHanger.elements["hanger-stub"];
    if (!stub || stub.kind !== "part") throw new Error("expected hanger-stub part");
    const withPlanned: ModelState = {
      ...withHanger,
      elements: { ...withHanger.elements, "hanger-stub": { ...stub, planned: { note: "TBD" } } },
    };
    expect(constructabilityReview(withPlanned, { categories: ["unsupported"] }).findings.map((f) => f.rule)).toEqual([UNSUPPORTED_RUN_RULE]);

    // Raising support_spacing_mm on the segment itself clears it.
    const seg = base.elements["trunk-s1"];
    if (!seg || seg.kind !== "run_segment") throw new Error("expected trunk-s1 segment");
    const withCustomSpacing: ModelState = {
      ...base,
      elements: { ...base.elements, "trunk-s1": { ...seg, values: { ...seg.values, support_spacing_mm: 15 * FT } } },
    };
    expect(constructabilityReview(withCustomSpacing, { categories: ["unsupported"] }).findings).toEqual([]);
  });
});

describe("ceiling-no-structure-above constructability rule", () => {
  function bayWithSlab(slabElevationFt: number, partAtXFt: number, partOffsetFt = 9): ModelState {
    const m = twoLevels("ceiling-struct-test");
    m.ok({ type: "update_level", levelId: "L2", elevationMm: slabElevationFt * FT });
    // Upper slab over [0, 30] x [0, 20]
    m.ok({ type: "create_element", kind: "slab", elementId: "slab-upper", levelId: "L2", values: { mark: "S-2" }, placement: { kind: "area", outline: box(0, 0, 30 * FT, 20 * FT) }, size: { thicknessMm: 8 * IN } });
    // Ceiling plane over [0, 50] x [0, 20] at 9 ft (extends past the slab!)
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg-1", levelId: "L1", heightMm: 9 * FT, form: "flat", outline: box(0, 0, 50 * FT, 20 * FT) }] });
    m.ok({ type: "place_part", partId: "light-1", typeId: "t-pendant", partType: SUSPENDED_LIGHT_TYPE, levelId: "L1", position: { x: partAtXFt * FT, y: 10 * FT }, offsetMm: partOffsetFt * FT, mark: "L-1" });
    return m.head;
  }

  it("flags a ceiling or suspended part with no slab, roof or beam within reach above, distinct from no-host", () => {
    // Diffuser sits in the ceiling at x = 40 ft (passes no-host!), but there is NO slab above x = 40 ft.
    const model = commitAll(bayWithSlab(12, 10), [
      { type: "place_part", partId: "diff-out", typeId: "t-diff", partType: CEILING_DIFFUSER_TYPE, levelId: "L1", position: { x: 40 * FT, y: 10 * FT }, offsetMm: 9 * FT, mark: "SD-1" },
    ]);
    const review = constructabilityReview(model, { categories: ["unsupported"] });
    // no-host does NOT flag diff-out (it has clg-1 at 9 ft), while ceiling-no-structure-above DOES flag it.
    expect(review.findings.map((f) => [f.rule, f.elementIds])).toEqual([[CEILING_NO_STRUCTURE_ABOVE_RULE, ["diff-out"]]]);
  });

  it("flags a suspended part whose nearest overhead slab is farther than max_reach_mm, and passes when within reach or under a beam/linked slab", () => {
    // Slab at 24 ft (underside ~23'-4"), light at 9 ft -> ~14'-2" gap > 12 ft default reach.
    const tooFar = bayWithSlab(24, 15, 9);
    const farReview = constructabilityReview(tooFar, { categories: ["unsupported"] });
    expect(farReview.findings).toMatchObject([{ rule: CEILING_NO_STRUCTURE_ABOVE_RULE, elementIds: ["light-1"] }]);
    expect(farReview.findings[0]?.message).toMatch(/within 12'-0" above it.*nearest is/);

    // Adding a structural beam at 14 ft above the light satisfies overhead support.
    const withBeam = commitAll(tooFar, [
      { type: "create_level", levelId: "L-BM", name: "Framing 14", elevationMm: 14 * FT },
      {
        type: "create_element", kind: "beam", elementId: "bm-1", levelId: "L-BM",
        values: { mark: "B-1" },
        placement: { kind: "line", start: { x: 5 * FT, y: 10 * FT }, end: { x: 25 * FT, y: 10 * FT } },
        size: { widthMm: 8 * IN, depthMm: 14 * IN },
      },
    ]);
    expect(constructabilityReview(withBeam, { categories: ["unsupported"] }).findings).toEqual([]);

    // Linked structural roof slab within reach satisfies overhead support; a floor slab below does not.
    const lm = new FixtureModel();
    withUpgradePolicy(() => true, () => lm.ok({ type: "place_part", partId: "pendant-1", typeId: "t-pendant", partType: SUSPENDED_LIGHT_TYPE, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT }, offsetMm: 14 * FT, mark: "L-LNK" }));
    // linkedBuilding() has ROOF at 24.5 ft -> ~10.5 ft above 14 ft -> within 12 ft reach!
    expect(constructabilityReview(lm.head, { categories: ["unsupported"], linked: [linkedBuilding()] }).findings).toEqual([]);
    // At 9 ft, ROOF at 24.5 ft is ~15.5 ft above -> flagged! (Floor slab at 0 ft is below and does not count.)
    const lowLinked = commitAll(lm.head, [
      { type: "place_part", partId: "pendant-low", typeId: "t-pendant", partType: SUSPENDED_LIGHT_TYPE, levelId: "lvl-1", position: { x: 25 * FT, y: 20 * FT }, offsetMm: 9 * FT, mark: "L-LOW" },
    ]);
    expect(constructabilityReview(lowLinked, { categories: ["unsupported"], linked: [linkedBuilding()] }).findings).toMatchObject([
      { rule: CEILING_NO_STRUCTURE_ABOVE_RULE, elementIds: ["pendant-low"] },
    ]);
  });

  it("reports unavailable when a model has no slabs, roofs or structural members, and notChecked for devices with unknown mounting", () => {
    const bare = twoLevels("bare-ceiling-struct").head;
    const bareReview = constructabilityReview(bare);
    expect(bareReview.rules.find((r) => r.rule === CEILING_NO_STRUCTURE_ABOVE_RULE)).toMatchObject({ state: "not run", why: expect.stringMatching(/No slabs, roofs or structural members/) });

    const withUnknown = commitAll(bayWithSlab(12, 10), [
      { type: "place_part", partId: "unk-1", typeId: "t-unk", partType: UNKNOWN_LIGHT_TYPE, levelId: "L1", position: { x: 40 * FT, y: 10 * FT }, offsetMm: 9 * FT, mark: "U-1" },
    ]);
    const review = constructabilityReview(withUnknown);
    expect(review.notChecked.find((n) => n.rule === CEILING_NO_STRUCTURE_ABOVE_RULE)).toMatchObject({
      rule: CEILING_NO_STRUCTURE_ABOVE_RULE,
      count: 1,
      elementIds: ["unk-1"],
    });
  });
});

describe("constructability tuning via firm and project rule settings", () => {
  it("applies firm and project overrides for enabled, severity and params, and invalidates memoization cleanly", () => {
    const m = twoLevels("tune-constructability");
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 24 * FT });
    m.ok({ type: "create_element", kind: "slab", elementId: "slab-hi", levelId: "L2", values: { mark: "S-HI" }, placement: { kind: "area", outline: box(0, 0, 30 * FT, 20 * FT) }, size: { thicknessMm: 8 * IN } });
    m.ok({
      type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct",
      system: { id: "sa", kind: "supply_air", name: "Supply Air" },
      size: { shape: "rect", width: 14 * IN, height: 10 * IN },
      elevationMm: 9 * FT,
      points: [{ x: 0, y: 5 * FT }, { x: 16 * FT, y: 5 * FT }],
    });
    m.ok({ type: "place_part", partId: "pendant-1", typeId: "t-pendant", partType: SUSPENDED_LIGHT_TYPE, levelId: "L1", position: { x: 10 * FT, y: 10 * FT }, offsetMm: 9 * FT, mark: "P-1" });

    // Baseline: both unsupported-run (16 ft > 10 ft) and ceiling-no-structure-above (~14 ft > 12 ft) fire as warnings.
    const base = constructabilityReview(m.head, { categories: ["unsupported"] });
    expect(base.findings.map((f) => [f.rule, f.severity]).sort()).toEqual([
      [CEILING_NO_STRUCTURE_ABOVE_RULE, "warning"],
      [UNSUPPORTED_RUN_RULE, "warning"],
    ]);

    // Firm raises unsupported-run severity to error and widens ceiling reach to 16 ft (4877 mm).
    const firmPlan = planRuleSettings(m.head, ALL_RULES, {
      layer: "Firm",
      rules: {
        [UNSUPPORTED_RUN_RULE]: { severity: "error" },
        [CEILING_NO_STRUCTURE_ABOVE_RULE]: { params: { max_reach_mm: 4877 } },
      },
    });
    expect(firmPlan.ok).toBe(true);
    if (!firmPlan.ok || !firmPlan.entry) throw new Error("expected firm settings entry");
    const withFirm = commitAll(m.head, [{ type: "save_catalog_entry", entry: firmPlan.entry }]);
    const afterFirm = constructabilityReview(withFirm, { categories: ["unsupported"] });
    expect(afterFirm.findings).toMatchObject([
      { rule: UNSUPPORTED_RUN_RULE, severity: "error", severityFrom: "warning", setBy: ["firm"], elementIds: ["duct-s1"] },
    ]);
    // minSeverity: "error" now includes the escalated finding.
    expect(constructabilityReview(withFirm, { categories: ["unsupported"], minSeverity: "error" }).total).toBe(1);

    // Project turns off unsupported-run with a note and tightens ceiling reach back to 10 ft (3048 mm).
    const projPlan = planRuleSettings(withFirm, ALL_RULES, {
      layer: "Project",
      rules: {
        [UNSUPPORTED_RUN_RULE]: { enabled: false, note: "Hangers modeled in fab software" },
        [CEILING_NO_STRUCTURE_ABOVE_RULE]: { params: { max_reach_mm: 3048 } },
      },
    });
    expect(projPlan.ok).toBe(true);
    if (!projPlan.ok || !projPlan.entry) throw new Error("expected project settings entry");
    const withProj = commitAll(withFirm, [{ type: "save_catalog_entry", entry: projPlan.entry }]);
    const afterProj = constructabilityReview(withProj, { categories: ["unsupported"] });
    expect(afterProj.findings.map((f) => f.rule)).toEqual([CEILING_NO_STRUCTURE_ABOVE_RULE]);
    expect(afterProj.turnedOff).toMatchObject([{ rule: UNSUPPORTED_RUN_RULE, setBy: "project", note: "Hangers modeled in fab software" }]);
    expect(afterProj.rules.find((r) => r.rule === UNSUPPORTED_RUN_RULE)).toMatchObject({
      state: "turned off",
      why: "Turned off by project setting: Hangers modeled in fab software",
      findings: 0,
    });

    // Resetting the project layer on both rules restores the firm layer.
    const resetPlan = planRuleSettings(withProj, ALL_RULES, {
      layer: "Project",
      rules: { [UNSUPPORTED_RUN_RULE]: null, [CEILING_NO_STRUCTURE_ABOVE_RULE]: null },
    });
    expect(resetPlan.ok).toBe(true);
    if (!resetPlan.ok || !resetPlan.entry) throw new Error("expected reset settings entry");
    const afterReset = constructabilityReview(commitAll(withProj, [{ type: "save_catalog_entry", entry: resetPlan.entry }]), { categories: ["unsupported"] });
    expect(afterReset.findings.map((f) => [f.rule, f.severity])).toEqual([[UNSUPPORTED_RUN_RULE, "error"]]);
    expect(afterReset.turnedOff).toEqual([]);
  });
});

describe("floor-opening-no-edge-framing constructability rule", () => {
  function elevatedSlabWithOpening(hole: Vec2[], levelId: "L1" | "L2" = "L2", extra: Partial<Command> = {}): ModelState {
    const m = twoLevels("floor-opening-framing-test");
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 12 * FT });
    m.ok({
      type: "create_element",
      kind: "slab",
      elementId: "slab-2",
      levelId,
      values: { mark: "S-2" },
      placement: { kind: "area", outline: box(0, 0, 30 * FT, 20 * FT), holes: [hole] },
      size: { thicknessMm: 8 * IN },
      ...extra,
    } as Command);
    return m.head;
  }

  const beamCmd = (elementId: string, start: Vec2, end: Vec2, opts: { levelId?: string; widthMm?: number; depthMm?: number; startOffsetMm?: number; endOffsetMm?: number } = {}): Command => ({
    type: "create_element",
    kind: "beam",
    elementId,
    levelId: opts.levelId ?? "L2",
    values: { mark: elementId.toUpperCase() },
    placement: {
      kind: "line",
      start,
      end,
      vertical: "top",
      ...(opts.startOffsetMm !== undefined ? { startOffsetMm: opts.startOffsetMm } : {}),
      ...(opts.endOffsetMm !== undefined ? { endOffsetMm: opts.endOffsetMm } : {}),
    },
    size: { widthMm: opts.widthMm ?? 8 * IN, depthMm: opts.depthMm ?? 14 * IN },
  } as Command);

  it("flags an unframed elevated floor opening with slab id, opening dimensions, level, and unframed edges", () => {
    // 6 ft x 4 ft opening on Level 2 with no beams or walls around it.
    const model = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT));
    const review = constructabilityReview(model, { categories: ["opening conflict"] });
    expect(review.findings).toMatchObject([
      {
        rule: FLOOR_OPENING_NO_EDGE_FRAMING_RULE,
        category: "opening conflict",
        severity: "warning",
        elementIds: ["slab-2"],
        level: "Level 2",
      },
    ]);
    const msg = review.findings[0]?.message ?? "";
    expect(msg).toContain("slab-2");
    expect(msg).toContain("opening #1");
    expect(msg).toContain(`6'-0" × 4'-0"`);
    expect(msg).toContain("Level 2");
    expect(msg).toMatch(/south.*east.*north.*west/);
  });

  it("passes with zero findings when all four edges are framed by perimeter beams or bearing walls", () => {
    const base = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT));
    const framedByBeams = commitAll(base, [
      beamCmd("bm-south", { x: 9 * FT, y: 8 * FT - 4 * IN }, { x: 17 * FT, y: 8 * FT - 4 * IN }),
      beamCmd("bm-north", { x: 9 * FT, y: 12 * FT + 4 * IN }, { x: 17 * FT, y: 12 * FT + 4 * IN }),
      beamCmd("bm-west", { x: 10 * FT - 4 * IN, y: 7 * FT }, { x: 10 * FT - 4 * IN, y: 13 * FT }),
      beamCmd("bm-east", { x: 16 * FT + 4 * IN, y: 7 * FT }, { x: 16 * FT + 4 * IN, y: 13 * FT }),
    ]);
    expect(constructabilityReview(framedByBeams, { categories: ["opening conflict"] }).findings).toEqual([]);

    // Bearing walls below (L1 up to L2 slab soffit) framing west/east + beams framing north/south also pass.
    const framedByWallsAndBeams = commitAll(base, [
      {
        type: "create_element", kind: "wall", elementId: "w-west", levelId: "L1",
        placement: { kind: "line", start: { x: 10 * FT - 4 * IN, y: 7 * FT }, end: { x: 10 * FT - 4 * IN, y: 13 * FT } },
        size: { thicknessMm: 8 * IN }, topLevelId: "L2", topOffsetMm: -8 * IN,
      } as Command,
      {
        type: "create_element", kind: "wall", elementId: "w-east", levelId: "L1",
        placement: { kind: "line", start: { x: 16 * FT + 4 * IN, y: 7 * FT }, end: { x: 16 * FT + 4 * IN, y: 13 * FT } },
        size: { thicknessMm: 8 * IN }, topLevelId: "L2", topOffsetMm: -8 * IN,
      } as Command,
      beamCmd("bm-south", { x: 10 * FT, y: 8 * FT - 4 * IN }, { x: 16 * FT, y: 8 * FT - 4 * IN }),
      beamCmd("bm-north", { x: 10 * FT, y: 12 * FT + 4 * IN }, { x: 16 * FT, y: 12 * FT + 4 * IN }),
    ]);
    expect(constructabilityReview(framedByWallsAndBeams, { categories: ["opening conflict"] }).findings).toEqual([]);
  });

  it("names only the unframed edges on a partially framed opening and ignores walls standing on top of the slab", () => {
    const base = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT));
    const partial = commitAll(base, [
      // Frame west and east edges only; leave south and north unframed.
      beamCmd("bm-west", { x: 10 * FT - 4 * IN, y: 7 * FT }, { x: 10 * FT - 4 * IN, y: 13 * FT }),
      beamCmd("bm-east", { x: 16 * FT + 4 * IN, y: 7 * FT }, { x: 16 * FT + 4 * IN, y: 13 * FT }),
      // A partition standing ON TOP of Level 2 along the north edge does NOT frame the slab below it.
      {
        type: "create_element", kind: "wall", elementId: "w-top-part", levelId: "L2",
        placement: { kind: "line", start: { x: 9 * FT, y: 12 * FT + 4 * IN }, end: { x: 17 * FT, y: 12 * FT + 4 * IN } },
        size: { thicknessMm: 5 * IN, heightMm: 9 * FT },
      } as Command,
    ]);
    const review = constructabilityReview(partial, { categories: ["opening conflict"] });
    expect(review.findings).toHaveLength(1);
    const msg = review.findings[0]?.message ?? "";
    expect(msg).toContain("lacks edge framing on 2 of 4 edges");
    expect(msg).toContain("south");
    expect(msg).toContain("north");
    expect(msg).not.toContain("west");
    expect(msg).not.toContain("east");
  });

  it("skips small core/sleeve openings below min_opening_span_mm and responds to tuning parameters", () => {
    // 250 mm x 250 mm (~10 in.) sleeve opening: below default 300 mm threshold -> 0 findings.
    const sleeve = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 10 * FT + 250, 8 * FT + 250));
    expect(constructabilityReview(sleeve, { categories: ["opening conflict"] }).findings).toEqual([]);

    // Lowering min_opening_span_mm to 200 mm catches the 250 mm opening.
    const tightened = planRuleSettings(sleeve, ALL_RULES, {
      layer: "Project",
      rules: { [FLOOR_OPENING_NO_EDGE_FRAMING_RULE]: { params: { min_opening_span_mm: 200 } } },
    });
    expect(tightened.ok).toBe(true);
    if (!tightened.ok || !tightened.entry) throw new Error("expected project settings");
    const afterTight = constructabilityReview(commitAll(sleeve, [{ type: "save_catalog_entry", entry: tightened.entry }]), { categories: ["opening conflict"] });
    expect(afterTight.findings.map((f) => f.rule)).toEqual([FLOOR_OPENING_NO_EDGE_FRAMING_RULE]);

    // Edge tolerance & vertical reach parameters control how far a beam may sit horizontally/vertically.
    const base = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT));
    const offsetBeams = commitAll(base, [
      // Beams set 350 mm off the edge (face 250 mm + 100 mm away -> > default 250 mm tolerance) and dropped 700 mm below soffit.
      beamCmd("bm-s", { x: 9 * FT, y: 8 * FT - 450 }, { x: 17 * FT, y: 8 * FT - 450 }, { startOffsetMm: -8 * IN - 700, endOffsetMm: -8 * IN - 700 }),
      beamCmd("bm-n", { x: 9 * FT, y: 12 * FT + 450 }, { x: 17 * FT, y: 12 * FT + 450 }, { startOffsetMm: -8 * IN - 700, endOffsetMm: -8 * IN - 700 }),
      beamCmd("bm-w", { x: 10 * FT - 450, y: 7 * FT }, { x: 10 * FT - 450, y: 13 * FT }, { startOffsetMm: -8 * IN - 700, endOffsetMm: -8 * IN - 700 }),
      beamCmd("bm-e", { x: 16 * FT + 450, y: 7 * FT }, { x: 16 * FT + 450, y: 13 * FT }, { startOffsetMm: -8 * IN - 700, endOffsetMm: -8 * IN - 700 }),
    ]);
    expect(constructabilityReview(offsetBeams, { categories: ["opening conflict"] }).findings).toHaveLength(1);
    const widened = planRuleSettings(offsetBeams, ALL_RULES, {
      layer: "Project",
      rules: { [FLOOR_OPENING_NO_EDGE_FRAMING_RULE]: { params: { edge_tolerance_mm: 500, vertical_reach_mm: 800 } } },
    });
    expect(widened.ok).toBe(true);
    if (!widened.ok || !widened.entry) throw new Error("expected project settings");
    expect(constructabilityReview(commitAll(offsetBeams, [{ type: "save_catalog_entry", entry: widened.entry }]), { categories: ["opening conflict"] }).findings).toEqual([]);
  });

  it("skips ground-supported slabs-on-grade and reports unavailable when no elevated openings exist", () => {
    const sog = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT), "L1");
    const review = constructabilityReview(sog);
    expect(review.findings.filter((f) => f.rule === FLOOR_OPENING_NO_EDGE_FRAMING_RULE)).toEqual([]);
    expect(review.rules.find((r) => r.rule === FLOOR_OPENING_NO_EDGE_FRAMING_RULE)).toMatchObject({
      state: "not run",
      why: expect.stringMatching(/No elevated floor or roof openings/),
    });
  });

  it("reports distinct findings for multiple openings on one slab and emits notChecked on partial reads without beams/walls", () => {
    const m = twoLevels("multi-opening-test");
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 12 * FT });
    m.ok({
      type: "create_element",
      kind: "slab",
      elementId: "slab-multi",
      levelId: "L2",
      values: { mark: "S-M" },
      placement: {
        kind: "area",
        outline: box(0, 0, 40 * FT, 20 * FT),
        holes: [box(4 * FT, 4 * FT, 10 * FT, 8 * FT), box(20 * FT, 4 * FT, 26 * FT, 8 * FT)],
      },
      size: { thicknessMm: 8 * IN },
    } as Command);

    const full = constructabilityReview(m.head, { categories: ["opening conflict"] });
    expect(full.findings).toHaveLength(2);
    expect(new Set(full.findings.map((f) => f.id)).size).toBe(2);
    expect(full.findings[0]?.message).toContain("opening #1");
    expect(full.findings[1]?.message).toContain("opening #2");

    // Partial read without beams/walls loaded emits notChecked instead of false positives.
    const engine = new LintEngine();
    engine.build(m.head);
    const partialFindings = engine.check({
      config: readLintConfig({ ruleset: "constructability" }),
      onlyRules: [FLOOR_OPENING_NO_EDGE_FRAMING_RULE],
      partial: true,
    });
    expect(partialFindings.length).toBeGreaterThan(0);
    expect(partialFindings.every((f) => isNotChecked(f))).toBe(true);
    expect(partialFindings[0]?.message).toMatch(/not checked for opening edge framing/);
  });

  it("recognizes linked structural beams framing an elevated opening", () => {
    const base = elevatedSlabWithOpening(box(10 * FT, 8 * FT, 16 * FT, 12 * FT));
    const slabTopMm = 12 * FT;
    const beamMinZ = slabTopMm - 18 * IN;
    const beamMaxZ = slabTopMm - 8 * IN;
    const linkedFraming = {
      modelId: "struct-link",
      label: "Structural IFC",
      discipline: "structure" as const,
      storeys: [{ name: "Level 2", elevationMm: slabTopMm }],
      elements: [
        { globalId: "B-S", name: "W12x26 South", ifcClass: "IfcBeam", kind: "beam" as const, storey: "Level 2", box: [9 * FT, 8 * FT - 8 * IN, beamMinZ, 17 * FT, 8 * FT, beamMaxZ] as const },
        { globalId: "B-N", name: "W12x26 North", ifcClass: "IfcBeam", kind: "beam" as const, storey: "Level 2", box: [9 * FT, 12 * FT, beamMinZ, 17 * FT, 12 * FT + 8 * IN, beamMaxZ] as const },
        { globalId: "B-W", name: "W12x26 West", ifcClass: "IfcBeam", kind: "beam" as const, storey: "Level 2", box: [10 * FT - 8 * IN, 7 * FT, beamMinZ, 10 * FT, 13 * FT, beamMaxZ] as const },
        { globalId: "B-E", name: "W12x26 East", ifcClass: "IfcBeam", kind: "beam" as const, storey: "Level 2", box: [16 * FT, 7 * FT, beamMinZ, 16 * FT + 8 * IN, 13 * FT, beamMaxZ] as const },
      ],
    };
    expect(constructabilityReview(base, { categories: ["opening conflict"], linked: [linkedFraming] }).findings).toEqual([]);
  });
});
